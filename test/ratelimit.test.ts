import { describe, it, expect, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  FigmaApiError,
  FigmaClient,
  FigmaRateLimitError,
  MAX_RETRY_AFTER_SEC,
} from "../src/figma/client.js";
import { CommentsService } from "../src/service.js";
import { formatThreadList } from "../src/format.js";
import type { Config } from "../src/config.js";
import type { Comment } from "../src/figma/types.js";
import { registerListComments } from "../src/tools/listComments.js";
import { registerGetCommentThread } from "../src/tools/getCommentThread.js";
import { registerGetCommentsSummary } from "../src/tools/getCommentsSummary.js";
import { registerRenderCommentTarget } from "../src/tools/renderCommentTarget.js";

// Low-entropy on purpose: a random-looking literal here trips gitleaks' generic-api-key rule.
const FILE_KEY = "fixturefile";
// A used-up monthly cap answers with Retry-After = time until the reset. Keep it
// under ~24.8 days: longer setTimeout delays overflow and fire at once, which
// would hide a client that tries to sleep through it.
const RESET_SEC = 10 * 24 * 60 * 60;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function rateLimited(headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ status: 429, err: "Rate limit exceeded" }), {
    status: 429,
    headers,
  });
}

/** The headers Figma sends when a Starter-plan View/Collab seat hits Tier 1's monthly cap. */
const STARTER_MONTHLY_CAP = {
  "retry-after": String(RESET_SEC),
  "x-figma-plan-tier": "starter",
  "x-figma-rate-limit-type": "low",
};

function mockFetch(handler: (url: string) => Response) {
  return vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
}

// --- FigmaClient: bounded 429 backoff ---

describe("FigmaClient 429 handling", () => {
  it("fails fast with a clear error when Retry-After is days away", async () => {
    const fetchImpl = mockFetch(() => rateLimited(STARTER_MONTHLY_CAP));
    // Real sleep: if the client waited out Retry-After, this test would hang.
    const client = new FigmaClient("test-token", fetchImpl as typeof fetch);

    const started = Date.now();
    const err = await client.getFile(FILE_KEY, 4).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(1000);

    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err).toBeInstanceOf(FigmaApiError);
    const rl = err as FigmaRateLimitError;
    expect(rl.status).toBe(429);
    expect(rl.info).toEqual({
      endpoint: `GET /v1/files/${FILE_KEY}`,
      retryAfterSec: RESET_SEC,
      planTier: "starter",
      rateLimitType: "low",
    });
    expect(rl.message).toContain("Figma API 429 (rate limited)");
    expect(rl.message).toContain("plan tier: starter");
    expect(rl.message).toContain("rate-limit type: low (View/Collab seat)");
    expect(rl.message).toContain("about 10 days");
    expect(rl.message).toContain("20 GET file / GET images requests a month");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("puts the reset time in the message", async () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const client = new FigmaClient(
      "test-token",
      mockFetch(() => rateLimited(STARTER_MONTHLY_CAP)) as typeof fetch,
      { now: () => now },
    );
    const err = (await client.getImages(FILE_KEY, ["1:2"]).catch((e) => e)) as FigmaRateLimitError;
    expect(err.info.endpoint).toBe(`GET /v1/images/${FILE_KEY}`);
    expect(err.resetAt?.toISOString()).toBe("2026-12-10T12:00:00.000Z");
    expect(err.message).toContain("around 2026-12-10 12:00 UTC");
  });

  it("only mentions the monthly Tier 1 cap for GET file / GET images", async () => {
    const sleep = vi.fn(async () => {});
    const client = new FigmaClient(
      "test-token",
      mockFetch(() =>
        rateLimited({ ...STARTER_MONTHLY_CAP, "retry-after": "20" }),
      ) as typeof fetch,
      { sleep },
    );
    const err = (await client.listComments(FILE_KEY).catch((e) => e)) as FigmaRateLimitError;
    expect(err.info.endpoint).toBe(`GET /v1/files/${FILE_KEY}/comments`);
    expect(err.message).toContain("Gave up after 3 retries");
    expect(err.message).not.toContain("a month");
  });

  it("accepts an HTTP-date Retry-After", async () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const client = new FigmaClient(
      "test-token",
      mockFetch(() => rateLimited({ "retry-after": "Wed, 02 Dec 2026 12:00:00 GMT" })) as typeof fetch,
      { now: () => now },
    );
    const err = (await client.getFile(FILE_KEY).catch((e) => e)) as FigmaRateLimitError;
    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err.info.retryAfterSec).toBe(2 * 24 * 60 * 60);
  });

  it("waits out a short Retry-After and retries", async () => {
    let calls = 0;
    const fetchImpl = mockFetch(() =>
      ++calls === 1
        ? rateLimited({ "retry-after": "2" })
        : jsonResponse({ comments: [] }),
    );
    const sleep = vi.fn(async () => {});
    const client = new FigmaClient("test-token", fetchImpl as typeof fetch, { sleep });

    await expect(client.listComments(FILE_KEY)).resolves.toEqual([]);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it(`still sleeps through a Retry-After of exactly ${MAX_RETRY_AFTER_SEC}s`, async () => {
    let calls = 0;
    const fetchImpl = mockFetch(() =>
      ++calls === 1
        ? rateLimited({ "retry-after": String(MAX_RETRY_AFTER_SEC) })
        : jsonResponse({ comments: [] }),
    );
    const sleep = vi.fn(async () => {});
    const client = new FigmaClient("test-token", fetchImpl as typeof fetch, { sleep });

    await client.listComments(FILE_KEY);
    expect(sleep).toHaveBeenCalledWith(MAX_RETRY_AFTER_SEC * 1000);
  });

  it("gives up after 3 retries, backing off exponentially without Retry-After", async () => {
    const fetchImpl = mockFetch(() => rateLimited());
    const sleep = vi.fn(async () => {});
    const client = new FigmaClient("test-token", fetchImpl as typeof fetch, { sleep });

    const err = (await client.listComments(FILE_KEY).catch((e) => e)) as FigmaRateLimitError;
    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err.message).toContain("Gave up after 3 retries");
    expect(err.message).toContain("Try again shortly");
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000, 4000]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});

// --- CommentsService: comments still come back when GET file is rate-limited ---

function comment(partial: Partial<Comment> & { id: string }): Comment {
  return {
    file_key: FILE_KEY,
    parent_id: "",
    user: { handle: "client" },
    created_at: "2026-11-20T10:00:00Z",
    message: "m",
    ...partial,
  };
}

const COMMENTS: Comment[] = [
  comment({
    id: "c1",
    order_id: "1",
    message: "make this blue",
    client_meta: { node_id: "1:360", node_offset: { x: 4, y: 4 } },
  }),
  comment({
    id: "c1r",
    parent_id: "c1",
    user: { handle: "designer" },
    created_at: "2026-11-21T10:00:00Z",
    message: "on it",
  }),
  comment({ id: "c2", order_id: "2", message: "too tight", client_meta: { x: 120.4, y: 730.6 } }),
  comment({ id: "c3", order_id: "3", message: "ship it", client_meta: null }),
  comment({
    id: "c4",
    order_id: "4",
    message: "old",
    resolved_at: "2026-11-22T00:00:00Z",
    client_meta: { node_id: "1:1", node_offset: { x: 0, y: 0 } },
  }),
];

const CONFIG: Config = { token: "test-token", enableWrites: false, treeTtlMs: 60_000, treeDepth: 4 };

/** Comments read fine (Tier 2); GET file and GET images (Tier 1) are capped for the month. */
function starterCappedFetch(treeResponse: () => Response = () => rateLimited(STARTER_MONTHLY_CAP)) {
  return mockFetch((url) => {
    if (url.includes("/comments")) return jsonResponse({ comments: COMMENTS });
    if (url.includes(`/v1/files/${FILE_KEY}`)) return treeResponse();
    if (url.includes("/v1/images/")) return rateLimited(STARTER_MONTHLY_CAP);
    throw new Error(`unexpected request: ${url}`);
  });
}

const treeRequests = (fetchImpl: ReturnType<typeof mockFetch>) =>
  fetchImpl.mock.calls.filter(([u]) => /\/v1\/files\/[^/]+(\?|$)/.test(String(u))).length;

describe("CommentsService when GET file is rate-limited", () => {
  it("returns every open thread quickly, with pinned node ids and a notice", async () => {
    const service = new CommentsService(CONFIG, starterCappedFetch() as typeof fetch);

    const started = Date.now();
    const { threads, notice } = await service.getEnrichedThreads(FILE_KEY);
    expect(Date.now() - started).toBeLessThan(1000);

    expect(threads.map((t) => t.thread.root.id)).toEqual(["c1", "c2", "c3"]);
    expect(threads.every((t) => t.layersUnavailable)).toBe(true);
    expect(threads[0].thread.replies.map((r) => r.message)).toEqual(["on it"]);
    expect(threads[0].target).toMatchObject({ nodeId: "1:360", name: "(layer name unavailable)" });
    expect(threads[1].target).toBeNull();
    expect(threads[2].target).toBeNull();

    expect(notice).toMatch(/^Note: layer names not resolved/);
    expect(notice).toContain("plan tier: starter");
    expect(notice).toContain("resets in about 10 days");
    expect(notice).not.toContain("\n");

    const out = formatThreadList(threads);
    expect(out).toContain("Target: node 1:360  (layer not resolved)");
    expect(out).toContain("Target: canvas point (120, 731)  (layer not resolved)");
    expect(out).toContain("Target: (unpinned)");
    expect(out).toContain('"make this blue"');
  });

  it("summarizes counts without grouping by layer", async () => {
    const service = new CommentsService(CONFIG, starterCappedFetch() as typeof fetch);
    const summary = await service.getSummary(FILE_KEY);
    expect(summary).toMatchObject({ total: 4, open: 3, resolved: 1 });
    expect(summary.byGroup.size).toBe(0);
    expect(summary.openThreads).toHaveLength(3);
    expect(summary.notice).toMatch(/layer names not resolved/);
  });

  it("returns a single thread (looked up by reply id) with the notice", async () => {
    const service = new CommentsService(CONFIG, starterCappedFetch() as typeof fetch);
    const result = await service.getThread(FILE_KEY, "c1r");
    expect(result?.enriched.thread.root.id).toBe("c1");
    expect(result?.enriched.target?.nodeId).toBe("1:360");
    expect(result?.notice).toMatch(/layer names not resolved/);
  });

  it("doesn't ask for the tree again until the limit resets", async () => {
    const fetchImpl = starterCappedFetch();
    const service = new CommentsService(CONFIG, fetchImpl as typeof fetch);
    await service.getEnrichedThreads(FILE_KEY);
    await service.getSummary(FILE_KEY);
    const second = await service.getEnrichedThreads(FILE_KEY);
    expect(treeRequests(fetchImpl)).toBe(1);
    expect(second.notice).toContain("resets in about 10 days");
  });

  it("still fails on errors other than rate limits", async () => {
    const service = new CommentsService(
      CONFIG,
      starterCappedFetch(() => jsonResponse({ err: "Forbidden" }, 403)) as typeof fetch,
    );
    const err = await service.getEnrichedThreads(FILE_KEY).catch((e) => e);
    expect(err).toBeInstanceOf(FigmaApiError);
    expect(err).not.toBeInstanceOf(FigmaRateLimitError);
    expect((err as FigmaApiError).status).toBe(403);
  });

  it("render target resolution fails with the rate-limit error", async () => {
    const service = new CommentsService(CONFIG, starterCappedFetch() as typeof fetch);
    const err = await service.resolveRenderNodeId(FILE_KEY, { commentId: "c1" }).catch((e) => e);
    expect(err).toBeInstanceOf(FigmaRateLimitError);
  });
});

// --- The MCP tools, end to end over an in-memory transport ---

async function connectTools(fetchImpl: typeof fetch) {
  const service = new CommentsService(CONFIG, fetchImpl);
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerListComments(server, service);
  registerGetCommentThread(server, service);
  registerGetCommentsSummary(server, service);
  registerRenderCommentTarget(server, service);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);

  return async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as Array<{ type: string; text?: string }>;
    return { isError: res.isError === true, texts: content.map((c) => c.text ?? "") };
  };
}

describe("read tools on a Starter file past its monthly limit", () => {
  it("list_comments returns the comments with a notice line", async () => {
    const call = await connectTools(starterCappedFetch() as typeof fetch);
    const { isError, texts } = await call("list_comments", { file: FILE_KEY });
    expect(isError).toBe(false);
    const [out] = texts;
    expect(out.split("\n")[0]).toMatch(/^Note: layer names not resolved/);
    expect(out).toContain("3 thread(s) (open only)");
    expect(out).toContain("Target: node 1:360  (layer not resolved)");
  });

  it("list_comments raw keeps the JSON block parseable", async () => {
    const call = await connectTools(starterCappedFetch() as typeof fetch);
    const { isError, texts } = await call("list_comments", { file: FILE_KEY, raw: true });
    expect(isError).toBe(false);
    expect(texts[0]).toMatch(/^Note: layer names not resolved/);
    const parsed = JSON.parse(texts[1]) as Array<{ root: { id: string } }>;
    expect(parsed.map((t) => t.root.id)).toEqual(["c1", "c2", "c3"]);
  });

  it("get_comments_summary and get_comment_thread succeed with the notice", async () => {
    const call = await connectTools(starterCappedFetch() as typeof fetch);

    const summary = await call("get_comments_summary", { file: FILE_KEY });
    expect(summary.isError).toBe(false);
    expect(summary.texts[0]).toMatch(/^Note: layer names not resolved/);
    expect(summary.texts[0]).toContain("Comments: 4 total, 3 open, 1 resolved.");
    expect(summary.texts[0]).toContain("#1 node 1:360: make this blue");
    expect(summary.texts[0]).not.toContain("Open threads by target");

    const thread = await call("get_comment_thread", { file: FILE_KEY, comment_id: "c1" });
    expect(thread.isError).toBe(false);
    expect(thread.texts[0]).toMatch(/^Note: layer names not resolved/);
    expect(thread.texts[0]).toContain('└ reply @designer: "on it"');
  });

  it("render_comment_target fails with the clear rate-limit message", async () => {
    const call = await connectTools(starterCappedFetch() as typeof fetch);

    const byComment = await call("render_comment_target", { file: FILE_KEY, comment_id: "c1" });
    expect(byComment.isError).toBe(true);
    expect(byComment.texts[0]).toContain("Figma API 429 (rate limited) on GET /v1/files/");
    expect(byComment.texts[0]).toContain("plan tier: starter");

    const byNode = await call("render_comment_target", { file: FILE_KEY, node_id: "1:360" });
    expect(byNode.isError).toBe(true);
    expect(byNode.texts[0]).toContain("Figma API 429 (rate limited) on GET /v1/images/");
  });
});
