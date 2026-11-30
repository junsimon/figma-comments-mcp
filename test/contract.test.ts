// The tool contract: what every MCP client (and the model) sees in tools/list.
// Names, input schemas and descriptions are the public API of this server —
// renaming a tool or parameter breaks users' prompts and saved workflows, and
// a description change changes how Claude uses the tool.
//
// The full contract is recorded in __snapshots__/tool-contract.json. If this
// test fails, the PR changed what clients see. If that's intended, update the
// snapshot with `npm run test:update` and commit it, so reviewers see exactly
// what changed for users in the diff.

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { connect } from "./support/mcp.js";

const READ_TOOLS = [
  "get_comment_thread",
  "get_comments_summary",
  "list_comments",
  "render_comment_target",
];
const WRITE_TOOLS = ["post_comment", "react_to_comment", "reply_to_comment"];

async function listTools(enableWrites: boolean) {
  const h = await connect({ config: { enableWrites } });
  try {
    const { tools } = await h.client.listTools();
    return [...tools].sort((a, b) => a.name.localeCompare(b.name));
  } finally {
    await h.close();
  }
}

describe("tool contract", () => {
  it("matches the recorded contract (names, input schemas, descriptions)", async () => {
    const tools = await listTools(true);
    await expect(JSON.stringify(tools, null, 2) + "\n").toMatchFileSnapshot(
      "./__snapshots__/tool-contract.json",
    );
  });

  it("exposes only the read tools when writes are disabled (the default)", async () => {
    const names = (await listTools(false)).map((t) => t.name);
    expect(names).toEqual(READ_TOOLS);
  });

  it("adds the write tools only when writes are enabled", async () => {
    const names = (await listTools(true)).map((t) => t.name);
    expect(names).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
  });

  it("gives every write tool an optional boolean dry_run", async () => {
    const tools = (await listTools(true)).filter((t) => WRITE_TOOLS.includes(t.name));
    for (const tool of tools) {
      const schema = tool.inputSchema as {
        properties: Record<string, { type?: string }>;
        required?: string[];
      };
      expect(schema.properties.dry_run?.type, tool.name).toBe("boolean");
      expect(schema.required ?? [], tool.name).not.toContain("dry_run");
    }
  });

  it("reports the version from package.json", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const h = await connect();
    try {
      expect(h.client.getServerVersion()).toEqual({
        name: "figma-comments-mcp",
        version: pkg.version,
      });
    } finally {
      await h.close();
    }
  });
});
