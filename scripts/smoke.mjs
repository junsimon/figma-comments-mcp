#!/usr/bin/env node
// Smoke test of the BUILT server, run the way an MCP client runs it:
// `node dist/index.js` over stdio. Catches what in-process tests can't —
// a broken build or import path, a crash on startup, and anything printed to
// stdout that isn't a protocol message (which corrupts the client connection).
//
// Makes no request to Figma: it only initializes and lists tools.
//
//   npm run test:smoke   (builds first)

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = join(root, "dist", "index.js");
const cliPath = join(root, "dist", "cli.js");
const TIMEOUT_MS = 10_000;

if (!existsSync(serverPath)) {
  console.error(`✗ ${serverPath} not found. Run \`npm run build\` first.`);
  process.exit(1);
}

/**
 * Explicit values for every variable the server reads, so a developer's local
 * .env can't change the outcome (the server's .env loader never overrides a
 * variable that is already set, even to "").
 */
function env(overrides) {
  return {
    PATH: process.env.PATH,
    FIGMA_TOKEN: "smoke-test-token",
    FIGMA_ENABLE_WRITES: "false",
    FIGMA_TREE_TTL_MS: "60000",
    FIGMA_TREE_DEPTH: "4",
    ...overrides,
  };
}

/** Start a process, collect stdout/stderr, resolve when it exits or times out. */
function run(path, args, envVars, stdinMessages = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path, ...args], { env: envVars, cwd: root });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`timed out after ${TIMEOUT_MS} ms\nstderr:\n${stderr}`));
    }, TIMEOUT_MS);

    child.stderr.on("data", (d) => (stderr += d));
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    if (!stdinMessages) {
      child.stdin.end();
      child.stdout.on("data", (d) => (stdout += d));
      return;
    }

    // Speak JSON-RPC: send each message once the previous response arrives.
    const pending = [...stdinMessages];
    const sendNext = () => {
      const msg = pending.shift();
      if (!msg) return child.stdin.end(); // server exits when stdin closes
      child.stdin.write(JSON.stringify(msg) + "\n");
      if (!("id" in msg)) sendNext(); // notifications get no response
    };
    child.stdout.on("data", (d) => {
      const before = stdout.split("\n").length;
      stdout += d;
      const after = stdout.split("\n").length;
      for (let i = before; i < after; i++) sendNext();
    });
    sendNext();
  });
}

async function listTools(enableWrites) {
  const messages = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "smoke-test", version: "0.0.0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ];
  const { stdout, stderr } = await run(
    serverPath,
    [],
    env({ FIGMA_ENABLE_WRITES: String(enableWrites) }),
    messages,
  );

  // Every stdout line must be a JSON-RPC message. A stray console.log breaks clients.
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  const parsed = lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      assert.fail(`stdout contains a non-JSON line (log to stderr instead): ${line}`);
    }
  });
  for (const msg of parsed) assert.equal(msg.jsonrpc, "2.0", `not JSON-RPC: ${JSON.stringify(msg)}`);

  const init = parsed.find((m) => m.id === 1);
  const list = parsed.find((m) => m.id === 2);
  assert.ok(init?.result, `initialize failed: ${JSON.stringify(init)}\nstderr:\n${stderr}`);
  assert.ok(list?.result, `tools/list failed: ${JSON.stringify(list)}\nstderr:\n${stderr}`);
  return { init: init.result, tools: list.result.tools.map((t) => t.name).sort(), stderr };
}

const checks = [
  [
    "server starts over stdio and lists only read tools by default",
    async () => {
      const { init, tools, stderr } = await listTools(false);
      assert.equal(init.serverInfo.name, "figma-comments-mcp");
      assert.deepEqual(tools, [
        "get_comment_thread",
        "get_comments_summary",
        "list_comments",
        "render_comment_target",
      ]);
      assert.match(stderr, /write tools disabled/);
    },
  ],
  [
    "write tools appear only with FIGMA_ENABLE_WRITES=true",
    async () => {
      const { tools, stderr } = await listTools(true);
      for (const name of ["post_comment", "react_to_comment", "reply_to_comment"]) {
        assert.ok(tools.includes(name), `${name} missing`);
      }
      assert.match(stderr, /dry_run defaults to true/);
    },
  ],
  [
    "server exits 1 with setup help when FIGMA_TOKEN is missing",
    async () => {
      const { code, stdout, stderr } = await run(serverPath, [], env({ FIGMA_TOKEN: "" }));
      assert.equal(code, 1);
      assert.equal(stdout, "");
      assert.match(stderr, /FIGMA_TOKEN is not set/);
    },
  ],
  [
    "CLI prints usage and exits 2 without a file argument",
    async () => {
      const { code, stderr } = await run(cliPath, [], env({}));
      assert.equal(code, 2);
      assert.match(stderr, /^Usage: figma-comments-cli/);
    },
  ],
];

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}\n  ${String(err.message).replace(/\n/g, "\n  ")}`);
  }
}
if (failed) {
  console.error(`\n${failed} smoke check(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${checks.length} smoke checks passed.`);
