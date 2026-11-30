import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CommentsService } from "../service.js";
import { formatThreadList } from "../format.js";
import { safe, text, json, toolInput, type ToolResult, ATTACHMENTS_NOTE } from "./helpers.js";

const inputSchema = {
  file: z
    .string()
    .describe("Figma file URL (any figma.com/design|file/<KEY>/... form) or a bare file key."),
  include_resolved: z
    .boolean()
    .optional()
    .describe("Include resolved threads. Default false (open threads only)."),
  as_markdown: z
    .boolean()
    .optional()
    .describe("Request comment text as markdown (as_md=true). Default true."),
  raw: z
    .boolean()
    .optional()
    .describe("Return raw enriched JSON instead of compact text blocks. Default false."),
};

export function registerListComments(server: McpServer, service: CommentsService): void {
  server.registerTool(
    "list_comments",
    {
      title: "List Figma comments",
      description:
        "List comment threads on a Figma file, grouped by thread and enriched with the design " +
        "node each thread is pinned to (layer name + breadcrumb path + node id). Defaults to " +
        "open threads only. Coordinate-only pins are resolved heuristically and flagged [inferred]." +
        ATTACHMENTS_NOTE,
      inputSchema: toolInput(inputSchema),
    },
    safe(async ({ file, include_resolved, as_markdown, raw }): Promise<ToolResult> => {
      const { threads, notice } = await service.getEnrichedThreads(file, {
        includeResolved: include_resolved ?? false,
        asMarkdown: as_markdown ?? true,
      });

      if (raw) {
        const result = json(
          threads.map((et) => ({
            root: et.thread.root,
            replies: et.thread.replies,
            target: et.target,
          })),
        );
        // Keep the JSON block parseable: the notice goes in its own content item.
        if (notice) result.content.unshift({ type: "text", text: notice });
        return result;
      }

      const header = `${threads.length} thread(s)${include_resolved ? "" : " (open only)"}:\n`;
      const prefix = notice ? `${notice}\n\n` : "";
      return text(prefix + header + "\n" + formatThreadList(threads));
    }),
  );
}
