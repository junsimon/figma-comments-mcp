import { z } from "zod";
import { FigmaApiError } from "../figma/client.js";

/**
 * A tool's input schema as registered with the MCP server.
 *
 * Clients are told not to send extra arguments (`additionalProperties: false`
 * in tools/list), but the server stays lenient: an unknown argument is dropped
 * before the handler runs, not rejected. That is how every tool has behaved
 * since the first release, and test/tools.read.test.ts pins it.
 *
 * zod 4 needs the explicit `meta` to keep that keyword: the SDK emits input
 * schemas with `io: "input"`, and in that mode a plain `z.object()` (which
 * strips unknown keys) gets no `additionalProperties` at all. `z.strictObject()`
 * would bring the keyword back but also start rejecting calls with unknown
 * arguments; the `meta` only changes what tools/list advertises.
 */
export function toolInput<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).meta({ additionalProperties: false });
}

export interface ToolResult {
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
  // The SDK's CallToolResult carries an index signature; mirror it so our
  // handler return type is assignable to what registerTool expects.
  [key: string]: unknown;
}

/**
 * Appended to the read-tool descriptions. The Figma REST API returns no
 * attachment data on comments (verified 2026-11), but the official Figma MCP's
 * get_comments does, so point the assistant there instead of letting it guess.
 */
export const ATTACHMENTS_NOTE =
  " Images attached to comments (e.g. pasted screenshots) are not included: the Figma REST " +
  "API does not expose them. If a comment may contain an image, read it with the official " +
  "Figma MCP's get_comments tool, which returns a temporary URL for each attachment.";

export function text(value: string): ToolResult {
  return { content: [{ type: "text", text: value }] };
}

export function json(value: unknown): ToolResult {
  return text(JSON.stringify(value, null, 2));
}

export function errorResult(err: unknown): ToolResult {
  const message =
    err instanceof FigmaApiError || err instanceof Error
      ? err.message
      : String(err);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/** Wrap an async handler so thrown errors become structured tool errors. */
export function safe<TArgs>(
  handler: (args: TArgs) => Promise<ToolResult>,
): (args: TArgs) => Promise<ToolResult> {
  return async (args: TArgs) => {
    try {
      return await handler(args);
    } catch (err) {
      return errorResult(err);
    }
  };
}
