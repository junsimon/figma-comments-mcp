// Environment variables are part of the public contract: users set them in
// their MCP client config, and changing a name or default silently changes
// behaviour for everyone on their next pull.

import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("requires FIGMA_TOKEN and explains how to create one", () => {
    for (const env of [{}, { FIGMA_TOKEN: "" }, { FIGMA_TOKEN: "   " }]) {
      expect(() => loadConfig(env)).toThrow(ConfigError);
    }
    expect(() => loadConfig({})).toThrow(/file_comments:read and file_content:read/);
  });

  it("defaults to writes off, 60 s tree cache, tree depth 4", () => {
    expect(loadConfig({ FIGMA_TOKEN: " tok " })).toEqual({
      token: "tok",
      enableWrites: false,
      treeTtlMs: 60_000,
      treeDepth: 4,
    });
  });

  it.each(["true", "TRUE", "1", "yes", " true "])(
    "enables writes for FIGMA_ENABLE_WRITES=%j",
    (value) => {
      expect(loadConfig({ FIGMA_TOKEN: "t", FIGMA_ENABLE_WRITES: value }).enableWrites).toBe(true);
    },
  );

  it.each(["false", "0", "no", "on", "", "truthy"])(
    "keeps writes off for FIGMA_ENABLE_WRITES=%j",
    (value) => {
      expect(loadConfig({ FIGMA_TOKEN: "t", FIGMA_ENABLE_WRITES: value }).enableWrites).toBe(false);
    },
  );

  it("reads the tree cache TTL and depth, ignoring invalid values", () => {
    expect(
      loadConfig({ FIGMA_TOKEN: "t", FIGMA_TREE_TTL_MS: "0", FIGMA_TREE_DEPTH: "0" }),
    ).toMatchObject({ treeTtlMs: 0, treeDepth: 0 });
    expect(
      loadConfig({ FIGMA_TOKEN: "t", FIGMA_TREE_TTL_MS: "-5", FIGMA_TREE_DEPTH: "2.5" }),
    ).toMatchObject({ treeTtlMs: 60_000, treeDepth: 4 });
    expect(
      loadConfig({ FIGMA_TOKEN: "t", FIGMA_TREE_TTL_MS: "abc", FIGMA_TREE_DEPTH: "deep" }),
    ).toMatchObject({ treeTtlMs: 60_000, treeDepth: 4 });
  });
});
