#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadDotenv } from "./env.js";
import { loadConfig, ConfigError } from "./config.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  loadDotenv();
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[figma-comments-mcp] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  const server = createServer(config);

  // stdout carries the MCP protocol; all logging goes to stderr.
  if (config.enableWrites) {
    console.error("[figma-comments-mcp] write tools enabled (dry_run defaults to true).");
  } else {
    console.error(
      "[figma-comments-mcp] write tools disabled. Set FIGMA_ENABLE_WRITES=true to enable.",
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[figma-comments-mcp] server ready on stdio.");
}

main().catch((err) => {
  console.error("[figma-comments-mcp] fatal:", err);
  process.exit(1);
});
