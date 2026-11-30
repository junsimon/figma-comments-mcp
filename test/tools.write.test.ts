// Write tools: the riskiest part of the server, because a mistake posts into a
// client's shared Figma file. These tests pin down the two safety layers:
//   1. write tools don't exist unless FIGMA_ENABLE_WRITES is on;
//   2. even then every write is a dry-run preview unless dry_run:false is passed.
// The fake API records every request, so "nothing was written" is checked by
// looking at what was actually sent, not at what the tool says it did.

import { afterEach, describe, expect, it } from "vitest";
import { connect, type Harness } from "./support/mcp.js";
import { FILE_KEY, FILE_URL } from "./fixtures/figma.js";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const WRITES_ON = { config: { enableWrites: true } };

/** Minimal valid arguments for each write tool, without dry_run. */
const MINIMAL_CALLS: Array<[string, Record<string, unknown>]> = [
  ["reply_to_comment", { file: FILE_KEY, comment_id: "101", message: "On it" }],
  ["react_to_comment", { file: FILE_KEY, comment_id: "101" }],
  ["post_comment", { file: FILE_KEY, message: "New note", node_id: "1:3" }],
];

describe("write safety", () => {
  it.each(MINIMAL_CALLS)("%s is not available when writes are disabled", async (name, args) => {
    h = await connect(); // default config: writes off
    // Refused either as an error result or a thrown protocol error, depending
    // on SDK version; what matters is that the call fails and nothing is sent.
    const out = await h
      .call(name, { ...args, dry_run: false })
      .catch((e: Error) => ({ isError: true, text: e.message }));
    expect(out.isError).toBe(true);
    expect(out.text).toContain("not found");
    expect(h.fake.writes()).toEqual([]);
  });

  it.each(MINIMAL_CALLS)("%s defaults to a dry run that sends nothing", async (name, args) => {
    h = await connect(WRITES_ON);
    const out = await h.call(name, args);
    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toMatchObject({ dry_run: true, action: name });
    expect(h.fake.writes()).toEqual([]);
  });

  it.each(MINIMAL_CALLS)("%s with dry_run:true sends nothing", async (name, args) => {
    h = await connect(WRITES_ON);
    await h.call(name, { ...args, dry_run: true });
    expect(h.fake.writes()).toEqual([]);
  });

  it.each(MINIMAL_CALLS)("%s with dry_run:false sends exactly one write", async (name, args) => {
    h = await connect(WRITES_ON);
    const out = await h.call(name, { ...args, dry_run: false });
    expect(out.isError).toBe(false);
    expect(h.fake.writes()).toHaveLength(1);
  });
});

describe("reply_to_comment", () => {
  it("previews the reply against the thread's root", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("reply_to_comment", {
      file: FILE_URL,
      comment_id: "102", // a reply: must be redirected to root 101
      message: "Done in v3",
    });
    expect(JSON.parse(out.text)).toEqual({
      dry_run: true,
      action: "reply_to_comment",
      file_key: FILE_KEY,
      would_post: { comment_id: "101", message: "Done in v3" },
      note: "Pass dry_run:false to actually post this reply.",
    });
  });

  it("posts to the root thread when dry_run:false", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("reply_to_comment", {
      file: FILE_KEY,
      comment_id: "103",
      message: "Done in v3",
      dry_run: false,
    });
    expect(out.text).toBe("Reply posted (id 9001) to thread 101.");
    const [write] = h.fake.writes();
    expect(write.url.pathname).toBe(`/v1/files/${FILE_KEY}/comments`);
    expect(write.body).toEqual({ comment_id: "101", message: "Done in v3" });
  });

  it("refuses to post when the comment doesn't exist", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("reply_to_comment", {
      file: FILE_KEY,
      comment_id: "nope",
      message: "Hello?",
      dry_run: false,
    });
    expect(out.text).toBe('No comment with id "nope" was found on this file.');
    expect(h.fake.writes()).toEqual([]);
  });

  it("rejects an empty message", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("reply_to_comment", {
      file: FILE_KEY,
      comment_id: "101",
      message: "",
      dry_run: false,
    });
    expect(out.isError).toBe(true);
    expect(h.fake.writes()).toEqual([]);
  });
});

describe("react_to_comment", () => {
  it("reacts with ✅ by default when dry_run:false", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("react_to_comment", {
      file: FILE_KEY,
      comment_id: "101",
      dry_run: false,
    });
    expect(out.text).toBe("Reaction :white_check_mark: added to comment 101.");
    const [write] = h.fake.writes();
    expect(write.url.pathname).toBe(`/v1/files/${FILE_KEY}/comments/101/reactions`);
    expect(write.body).toEqual({ emoji: ":white_check_mark:" });
  });

  it("uses the requested emoji", async () => {
    h = await connect(WRITES_ON);
    await h.call("react_to_comment", {
      file: FILE_KEY,
      comment_id: "101",
      emoji: ":eyes:",
      dry_run: false,
    });
    expect(h.fake.writes()[0].body).toEqual({ emoji: ":eyes:" });
  });
});

describe("post_comment", () => {
  it("pins to a node, converting URL-style ids (1-3) to API ids (1:3)", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("post_comment", {
      file: FILE_KEY,
      message: "Check contrast",
      node_id: "1-3",
    });
    expect(JSON.parse(out.text).would_post).toEqual({
      message: "Check contrast",
      client_meta: { node_id: "1:3", node_offset: { x: 0, y: 0 } },
    });
  });

  it("pins to canvas coordinates and posts when dry_run:false", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("post_comment", {
      file: FILE_KEY,
      message: "Gap here",
      x: 450,
      y: 120,
      dry_run: false,
    });
    expect(out.text).toBe("Comment posted (id 9001).");
    expect(h.fake.writes()[0].body).toEqual({
      message: "Gap here",
      client_meta: { x: 450, y: 120 },
    });
  });

  it("refuses to post without a position", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("post_comment", {
      file: FILE_KEY,
      message: "Where?",
      x: 10, // y missing
      dry_run: false,
    });
    expect(out).toMatchObject({
      isError: true,
      text: "Error: Provide either node_id, or both x and y, to position the comment.",
    });
    expect(h.fake.writes()).toEqual([]);
  });

  it("refuses a node pin and coordinates together instead of dropping the coordinates", async () => {
    h = await connect(WRITES_ON);
    const out = await h.call("post_comment", {
      file: FILE_KEY,
      message: "Both?",
      node_id: "1:3",
      x: 10,
      y: 20,
      dry_run: false,
    });
    expect(out).toMatchObject({
      isError: true,
      text: "Error: Provide either node_id or x/y to position the comment, not both.",
    });
    expect(h.fake.writes()).toEqual([]);
  });
});
