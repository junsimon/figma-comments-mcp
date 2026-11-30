import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import { CommentsService } from "./service.js";
import { VERSION } from "./version.js";
import { registerListComments } from "./tools/listComments.js";
import { registerGetCommentThread } from "./tools/getCommentThread.js";
import { registerGetCommentsSummary } from "./tools/getCommentsSummary.js";
import { registerRenderCommentTarget } from "./tools/renderCommentTarget.js";
import { registerReplyToComment } from "./tools/replyToComment.js";
import { registerReactToComment } from "./tools/reactToComment.js";
import { registerPostComment } from "./tools/postComment.js";

/**
 * Build the MCP server with every tool registered, without connecting a
 * transport. `index.ts` wires it to stdio; tests connect it to an in-memory
 * client and pass a fake `fetch` so no request reaches Figma.
 */
export function createServer(config: Config, fetchImpl: typeof fetch = fetch): McpServer {
  const service = new CommentsService(config, fetchImpl);
  const server = new McpServer({
    name: "figma-comments-mcp",
    version: VERSION,
  });

  // Read tools (Phase 1) — always available.
  registerListComments(server, service);
  registerGetCommentThread(server, service);
  registerGetCommentsSummary(server, service);
  registerRenderCommentTarget(server, service);

  // Write tools (Phase 2) — gated behind FIGMA_ENABLE_WRITES.
  if (config.enableWrites) {
    registerReplyToComment(server, service);
    registerReactToComment(server, service);
    registerPostComment(server, service);
  }

  return server;
}
