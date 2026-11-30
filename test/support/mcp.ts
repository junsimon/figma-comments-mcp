// Connects a real MCP client to the real server over an in-memory transport,
// so tests exercise the same path Claude does: tools/list, argument
// validation, the handler, and the result shape on the wire.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Config } from "../../src/config.js";
import { createServer } from "../../src/server.js";
import { createFakeFigma, type FakeFigma } from "./fakeFigma.js";

export interface CallOutcome {
  isError: boolean;
  /** All text content blocks joined. */
  text: string;
  content: Array<{ type: string; [key: string]: unknown }>;
}

export interface Harness {
  client: Client;
  fake: FakeFigma;
  call(name: string, args?: Record<string, unknown>): Promise<CallOutcome>;
  close(): Promise<void>;
}

export const TEST_CONFIG: Config = {
  token: "test-token",
  enableWrites: false,
  treeTtlMs: 60_000,
  treeDepth: 4,
};

export async function connect(
  opts: { config?: Partial<Config>; fake?: FakeFigma } = {},
): Promise<Harness> {
  const fake = opts.fake ?? createFakeFigma();
  const server = createServer({ ...TEST_CONFIG, ...opts.config }, fake.fetch);
  const client = new Client({ name: "figma-comments-mcp-tests", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    fake,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const content = (result.content ?? []) as CallOutcome["content"];
      return {
        isError: result.isError === true,
        text: content
          .filter((c) => c.type === "text")
          .map((c) => c.text as string)
          .join("\n"),
        content,
      };
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
