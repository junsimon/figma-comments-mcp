// Read tools, end to end through MCP against the fake Figma API.
// The inline snapshots record today's output text. Claude reads this text, so
// a formatting change is a user-visible change: if a snapshot fails, check the
// new output is what you want, then update with `npm run test:update`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, type Harness } from "./support/mcp.js";
import { createFakeFigma } from "./support/fakeFigma.js";
import { FILE_KEY, FILE_URL, NULL_RENDER_NODE } from "./fixtures/figma.js";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const TREE_FETCH = /^\/v1\/files\/[^/]+$/;

describe("list_comments", () => {
  it("lists open threads, sorted by pin number, enriched with their target layer", async () => {
    h = await connect();
    const out = await h.call("list_comments", { file: FILE_KEY });
    expect(out.isError).toBe(false);
    expect(out.text).toMatchInlineSnapshot(`
      "5 thread(s) (open only):

      #1  [OPEN]  @anna  2026-11-01
      Target: Checkout / Cart / CTA Button  (node 1:3)
      "Make the CTA bigger"
        └ reply @jan: "Use the primary size from the DS"
        └ reply @petr: "Agreed, 56px tall?"
        reactions: 👍 x2  👀 x1

      #2  [OPEN]  @petr  2026-11-02
      Target: Checkout / Payment / Card form  (node 2:2)  [inferred]
      "Label alignment is off here"

      #4  [OPEN]  @petr  2026-11-04
      Target: (unknown node)  (node 9:99)
      "Is this still needed?"

      #5  [OPEN]  @anna  2026-11-05
      Target: (no node — unpinned or coordinates outside any node)
      "General: use the brand font everywhere"

      #10  [OPEN]  @jan  2026-11-06
      Target: Checkout / Payment  (node 2:1)
      "Spacing:
      - top 24
      - bottom 32""
    `);
  });

  it("includes resolved threads when asked", async () => {
    h = await connect();
    const out = await h.call("list_comments", { file: FILE_KEY, include_resolved: true });
    expect(out.text).toContain("#3  [RESOLVED]");
    expect(out.text).toContain(`└ reply @jan: "Fixed in v2"`);
    expect(out.text.split("\n")[0]).toBe("6 thread(s):");
  });

  it("returns structured JSON with raw:true", async () => {
    h = await connect();
    const out = await h.call("list_comments", { file: FILE_KEY, raw: true });
    const threads = JSON.parse(out.text);
    expect(threads).toHaveLength(5);
    expect(Object.keys(threads[0]).sort()).toEqual(["replies", "root", "target"]);
    expect(threads[0].root.id).toBe("101");
    expect(threads[0].replies.map((r: { id: string }) => r.id)).toEqual(["103", "102"]);
    expect(threads[0].target).toEqual({
      nodeId: "1:3",
      name: "CTA Button",
      type: "INSTANCE",
      path: "Checkout / Cart / CTA Button",
      inferred: false,
    });
  });

  it("accepts a full Figma URL and asks for markdown comments by default", async () => {
    h = await connect();
    const out = await h.call("list_comments", { file: FILE_URL });
    expect(out.isError).toBe(false);
    const commentsReq = h.fake.requests.find((r) => r.url.pathname.endsWith("/comments"));
    expect(commentsReq?.url.searchParams.get("as_md")).toBe("true");
    expect(commentsReq?.headers.get("x-figma-token")).toBe("test-token");
  });

  it("drops as_md when as_markdown:false", async () => {
    h = await connect();
    await h.call("list_comments", { file: FILE_KEY, as_markdown: false });
    const commentsReq = h.fake.requests.find((r) => r.url.pathname.endsWith("/comments"));
    expect(commentsReq?.url.search).toBe("");
  });

  it("fetches the file tree with a bounded depth, once per TTL window", async () => {
    // The tree fetch (GET /v1/files/:key) is the expensive, tightly rate-limited
    // call, so repeated tool calls must reuse the cached tree.
    h = await connect();
    await h.call("list_comments", { file: FILE_KEY });
    await h.call("get_comments_summary", { file: FILE_KEY });
    await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "101" });
    expect(h.fake.count(TREE_FETCH)).toBe(1);
    const treeReq = h.fake.requests.find((r) => TREE_FETCH.test(r.url.pathname));
    expect(treeReq?.url.searchParams.get("depth")).toBe("4");
  });

  it("refetches the tree once the TTL has passed (TTL 0 = always)", async () => {
    h = await connect({ config: { treeTtlMs: 0 } });
    await h.call("list_comments", { file: FILE_KEY });
    await h.call("list_comments", { file: FILE_KEY });
    expect(h.fake.count(TREE_FETCH)).toBe(2);
  });

  it("returns a clear error for input that isn't a Figma file", async () => {
    h = await connect();
    const out = await h.call("list_comments", { file: "not a figma link" });
    expect(out).toMatchObject({ isError: true });
    expect(out.text).toMatchInlineSnapshot(`"Error: Could not extract a Figma file key from "not a figma link". Provide a full Figma URL (https://www.figma.com/design/<KEY>/...) or a bare file key."`);
    expect(h.fake.requests).toHaveLength(0);
  });

  it("maps a Figma 404 to an actionable error", async () => {
    h = await connect();
    const out = await h.call("list_comments", { file: "UnknownKey999" });
    expect(out.isError).toBe(true);
    expect(out.text).toMatchInlineSnapshot(`"Error: Figma API 404 (not found): wrong file key, or the token's account cannot access this file. Check the file key and that the file is shared with the token owner. — {"status":404,"err":"Not found"}"`);
  });

  it("maps a Figma 403 to an error that names the required scopes", async () => {
    const fake = createFakeFigma(
      () => new Response(JSON.stringify({ status: 403, err: "Invalid token" }), { status: 403 }),
    );
    h = await connect({ fake });
    const out = await h.call("list_comments", { file: FILE_KEY });
    expect(out.isError).toBe(true);
    expect(out.text).toMatchInlineSnapshot(`"Error: Figma API 403 (forbidden): token is invalid/expired or missing a required scope (need file_comments:read + file_content:read; file_comments:write for write tools). — {"status":403,"err":"Invalid token"}"`);
  });

  it("rejects a call without the required file argument", async () => {
    // The exact wording comes from the MCP SDK and zod, so only pin down that
    // the call fails before reaching Figma and names the missing argument.
    h = await connect();
    const out = await h.call("list_comments", {});
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/invalid arguments/i);
    expect(out.text).toContain("file");
    expect(h.fake.requests).toHaveLength(0);
  });

  it("ignores arguments it doesn't know instead of rejecting the call", async () => {
    // tools/list advertises additionalProperties:false, but the server has
    // always dropped unknown keys rather than failing (see toolInput in
    // src/tools/helpers.ts). Rejecting them would break calls that work today,
    // so if this changes, it should be on purpose.
    h = await connect();
    const out = await h.call("list_comments", { file: FILE_KEY, includeResolved: true, bogus: 1 });
    expect(out.isError).toBe(false);
    expect(out.text.split("\n")[0]).toBe("5 thread(s) (open only):");
  });
});

describe("get_comment_thread", () => {
  it("returns the full thread for a root comment id", async () => {
    h = await connect();
    const out = await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "101" });
    expect(out.text).toMatchInlineSnapshot(`
      "Thread (open):

      #1  [OPEN]  @anna  2026-11-01
      Target: Checkout / Cart / CTA Button  (node 1:3)
      "Make the CTA bigger"
        └ reply @jan: "Use the primary size from the DS"
        └ reply @petr: "Agreed, 56px tall?"
        reactions: 👍 x2  👀 x1"
    `);
  });

  it("resolves a reply id to its whole root thread", async () => {
    h = await connect();
    const byRoot = await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "101" });
    const byReply = await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "102" });
    expect(byReply.text).toBe(byRoot.text);
  });

  it("shows when a thread was resolved", async () => {
    h = await connect();
    const out = await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "302" });
    expect(out.text.split("\n")[0]).toBe("Thread (resolved at 2026-11-05T15:30:00Z):");
  });

  it("says so when the comment id doesn't exist", async () => {
    h = await connect();
    const out = await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "nope" });
    expect(out).toMatchObject({
      isError: false,
      text: 'No comment with id "nope" was found on this file.',
    });
  });
});

describe("get_comments_summary", () => {
  it("counts threads and groups the open ones by page", async () => {
    h = await connect();
    const out = await h.call("get_comments_summary", { file: FILE_URL });
    expect(out.text).toMatchInlineSnapshot(`
      "Comments: 6 total, 5 open, 1 resolved.

      Open threads by target:
        - Checkout: 3
        - (unknown node): 1
        - (unpinned): 1

      Open threads:
        #1 Checkout / Cart / CTA Button: Make the CTA bigger
        #2 Checkout / Payment / Card form: Label alignment is off here
        #4 (unknown node): Is this still needed?
        #5 (unpinned): General: use the brand font everywhere
        #10 Checkout / Payment: Spacing: - top 24 - bottom 32"
    `);
  });
});

describe("render_comment_target", () => {
  it("renders an explicit node and returns the URL plus the image", async () => {
    h = await connect();
    const out = await h.call("render_comment_target", { file: FILE_KEY, node_id: "1:3" });
    expect(out.isError).toBe(false);
    expect(out.text).toMatchInlineSnapshot(`
      "Target: node 1:3
      Image URL (temporary): https://figma-renders.test/render-1-3.png"
    `);
    expect(out.content[1]).toEqual({
      type: "image",
      data: Buffer.from("fake-png-bytes").toString("base64"),
      mimeType: "image/png",
    });
    const imagesReq = h.fake.requests.find((r) => r.url.pathname.startsWith("/v1/images/"));
    expect(Object.fromEntries(imagesReq!.url.searchParams)).toEqual({
      ids: "1:3",
      scale: "2",
      format: "png",
    });
  });

  it("resolves the node from a comment id, including inferred pins", async () => {
    h = await connect();
    const out = await h.call("render_comment_target", {
      file: FILE_KEY,
      comment_id: "201",
      scale: 1,
    });
    expect(out.text.split("\n")[0]).toBe(
      "Target: Checkout / Payment / Card form (node 2:2) [inferred]",
    );
  });

  it("explains when the node renders to nothing", async () => {
    h = await connect();
    const out = await h.call("render_comment_target", {
      file: FILE_KEY,
      node_id: NULL_RENDER_NODE,
    });
    expect(out.isError).toBe(false);
    expect(out.content).toHaveLength(1);
    expect(out.text).toContain("Figma returned no image for this node");
    expect(out.text).toContain("no node with this id exists");
  });

  it("errors when the comment has no pin to render", async () => {
    h = await connect();
    const out = await h.call("render_comment_target", { file: FILE_KEY, comment_id: "501" });
    expect(out.isError).toBe(true);
    expect(out.text).toMatchInlineSnapshot(`"Error: Could not resolve a target node for comment "501" (unpinned or coordinates outside any node)."`);
  });

  it("errors when neither comment_id nor node_id is given", async () => {
    h = await connect();
    const out = await h.call("render_comment_target", { file: FILE_KEY });
    expect(out).toMatchObject({
      isError: true,
      text: "Error: Provide either comment_id or node_id.",
    });
    expect(h.fake.requests).toHaveLength(0);
  });

  it("still returns the URL if downloading the image fails", async () => {
    const fake = createFakeFigma((req) =>
      req.url.pathname.startsWith("/render-") ? new Response("", { status: 500 }) : undefined,
    );
    h = await connect({ fake });
    const out = await h.call("render_comment_target", { file: FILE_KEY, node_id: "1:3" });
    expect(out.isError).toBe(false);
    expect(out.content.map((c) => c.type)).toEqual(["text"]);
    expect(out.text).toContain("Image URL (temporary):");
  });
});

describe("when Figma's monthly limit for file reads is used up (Starter plan)", () => {
  // GET file and GET images are Tier 1: up to 20 a month on Starter for every
  // seat. Comments are Tier 2, so they must still come back, without
  // layer names, instead of every read tool failing.
  const TIER_1 = /^\/v1\/(files\/[^/]+|images\/[^/]+)$/;
  const monthlyCap = () =>
    createFakeFigma((req) =>
      TIER_1.test(req.url.pathname)
        ? new Response(JSON.stringify({ status: 429, err: "Rate limit exceeded" }), {
            status: 429,
            headers: {
              "retry-after": String(10 * 24 * 60 * 60),
              "x-figma-plan-tier": "starter",
              "x-figma-rate-limit-type": "low",
            },
          })
        : undefined,
    );

  beforeEach(() => {
    // Only Date is faked, so the reset time in the output is stable.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("list_comments returns every thread with its pinned node id and a one-line note", async () => {
    h = await connect({ fake: monthlyCap() });
    const out = await h.call("list_comments", { file: FILE_KEY });
    expect(out.isError).toBe(false);
    expect(out.text).toMatchInlineSnapshot(`
      "Note: layer names not resolved. Figma's rate limit for reading the file tree was hit (plan tier: starter). It resets in about 10 days (around 2026-12-10 12:00 UTC). Comments are complete; targets show only the pinned node id.

      5 thread(s) (open only):

      #1  [OPEN]  @anna  2026-11-01
      Target: node 1:3  (layer not resolved)
      "Make the CTA bigger"
        └ reply @jan: "Use the primary size from the DS"
        └ reply @petr: "Agreed, 56px tall?"
        reactions: 👍 x2  👀 x1

      #2  [OPEN]  @petr  2026-11-02
      Target: canvas point (600, 200)  (layer not resolved)
      "Label alignment is off here"

      #4  [OPEN]  @petr  2026-11-04
      Target: node 9:99  (layer not resolved)
      "Is this still needed?"

      #5  [OPEN]  @anna  2026-11-05
      Target: (unpinned)
      "General: use the brand font everywhere"

      #10  [OPEN]  @jan  2026-11-06
      Target: node 2:1  (layer not resolved)
      "Spacing:
      - top 24
      - bottom 32""
    `);
  });

  it("list_comments raw:true keeps the JSON in its own content block", async () => {
    h = await connect({ fake: monthlyCap() });
    const out = await h.call("list_comments", { file: FILE_KEY, raw: true });
    expect(out.isError).toBe(false);
    expect(out.content).toHaveLength(2);
    expect(out.content[0].text).toMatch(/^Note: layer names not resolved\./);
    const threads = JSON.parse(out.content[1].text as string);
    expect(threads).toHaveLength(5);
    expect(threads[0].target).toEqual({
      nodeId: "1:3",
      name: "(layer name unavailable)",
      type: "UNKNOWN",
      path: "",
      inferred: false,
      layerUnavailable: true,
    });
    expect(threads[1].target).toBeNull(); // coordinate pin: can't hit-test without the tree
  });

  it("get_comments_summary still counts threads, but can't group them by page", async () => {
    h = await connect({ fake: monthlyCap() });
    const out = await h.call("get_comments_summary", { file: FILE_KEY });
    expect(out.isError).toBe(false);
    expect(out.text).toMatchInlineSnapshot(`
      "Note: layer names not resolved. Figma's rate limit for reading the file tree was hit (plan tier: starter). It resets in about 10 days (around 2026-12-10 12:00 UTC). Comments are complete; targets show only the pinned node id.

      Comments: 6 total, 5 open, 1 resolved.

      Open threads:
        #1 node 1:3: Make the CTA bigger
        #2 canvas point (600, 200): Label alignment is off here
        #4 node 9:99: Is this still needed?
        #5 (unpinned): General: use the brand font everywhere
        #10 node 2:1: Spacing: - top 24 - bottom 32"
    `);
  });

  it("get_comment_thread returns the thread with the note", async () => {
    h = await connect({ fake: monthlyCap() });
    const out = await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "102" });
    expect(out.isError).toBe(false);
    expect(out.text).toMatchInlineSnapshot(`
      "Note: layer names not resolved. Figma's rate limit for reading the file tree was hit (plan tier: starter). It resets in about 10 days (around 2026-12-10 12:00 UTC). Comments are complete; targets show only the pinned node id.

      Thread (open):

      #1  [OPEN]  @anna  2026-11-01
      Target: node 1:3  (layer not resolved)
      "Make the CTA bigger"
        └ reply @jan: "Use the primary size from the DS"
        └ reply @petr: "Agreed, 56px tall?"
        reactions: 👍 x2  👀 x1"
    `);
  });

  it("doesn't ask for the tree again until the limit resets", async () => {
    h = await connect({ fake: monthlyCap(), config: { treeTtlMs: 0 } });
    await h.call("list_comments", { file: FILE_KEY });
    await h.call("get_comments_summary", { file: FILE_KEY });
    await h.call("get_comment_thread", { file: FILE_KEY, comment_id: "101" });
    expect(h.fake.count(TREE_FETCH)).toBe(1);
  });

  it("render_comment_target fails with an error that says when the limit resets", async () => {
    h = await connect({ fake: monthlyCap() });
    const byComment = await h.call("render_comment_target", { file: FILE_KEY, comment_id: "101" });
    expect(byComment.isError).toBe(true);
    expect(byComment.text).toMatchInlineSnapshot(`"Error: Figma API 429 (rate limited) on GET /v1/files/FixtureKey123 — plan tier: starter, rate-limit type: low (View/Collab seat). Figma says retry in about 10 days (around 2026-12-10 12:00 UTC). On Starter plans, Figma allows up to 20 GET file / GET images requests a month for every seat, Full and Dev included. The limit follows the plan that owns the file; only a Full or Dev seat on a paid plan raises it to a per-minute limit."`);

    const byNode = await h.call("render_comment_target", { file: FILE_KEY, node_id: "1:3" });
    expect(byNode.isError).toBe(true);
    expect(byNode.text).toContain("Figma API 429 (rate limited) on GET /v1/images/FixtureKey123");
  });

  it("other tree errors still fail the call", async () => {
    // Only rate limits fall back to unenriched comments; a 403 (e.g. a token
    // without file_content:read) still surfaces as an error.
    const fake = createFakeFigma((req) =>
      TREE_FETCH.test(req.url.pathname)
        ? new Response(JSON.stringify({ status: 403, err: "Forbidden" }), { status: 403 })
        : undefined,
    );
    h = await connect({ fake });
    const out = await h.call("list_comments", { file: FILE_KEY });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Error: Figma API 403 \(forbidden\)/);
  });
});
