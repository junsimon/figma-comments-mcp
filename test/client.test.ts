// FigmaClient: request shape, error mapping and the 429 retry/backoff policy.
// Rate limiting matters most on Starter-plan files, where the budget is tiny,
// so any change to how the client waits or gives up must show up here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FigmaApiError, FigmaClient } from "../src/figma/client.js";

const KEY = "FixtureKey123"; // gitleaks:allow (fake Figma file key, not a secret)

interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch that replays the given responses in order and records each call. */
function scripted(...responses: Array<() => Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[calls.length - 1];
    if (!next) throw new Error(`unexpected extra request #${calls.length} to ${url}`);
    return next();
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const ok = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });
const rateLimited = (retryAfter?: string) => () =>
  new Response("", {
    status: 429,
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  });

describe("requests", () => {
  it("authenticates with the token header and asks for markdown comments", async () => {
    const { fetchImpl, calls } = scripted(ok({ comments: [] }));
    await new FigmaClient("test-token", fetchImpl).listComments(KEY);
    expect(calls[0].url).toBe(`https://api.figma.com/v1/files/${KEY}/comments?as_md=true`);
    expect(calls[0].init.method).toBe("GET");
    expect(calls[0].init.headers).toEqual({ "X-Figma-Token": "test-token" });
  });

  it("bounds the file tree depth only when a depth is given", async () => {
    const { fetchImpl, calls } = scripted(ok({}), ok({}));
    const client = new FigmaClient("t", fetchImpl);
    await client.getFile(KEY, 4);
    await client.getFile(KEY, 0);
    expect(calls.map((c) => c.url)).toEqual([
      `https://api.figma.com/v1/files/${KEY}?depth=4`,
      `https://api.figma.com/v1/files/${KEY}`,
    ]);
  });

  it("sends JSON bodies on writes and tolerates empty responses", async () => {
    const { fetchImpl, calls } = scripted(() => new Response("", { status: 200 }));
    const result = await new FigmaClient("t", fetchImpl).postReaction(KEY, "101", ":eyes:");
    expect(result).toEqual({});
    expect(calls[0].init).toMatchObject({
      method: "POST",
      headers: { "X-Figma-Token": "t", "Content-Type": "application/json" },
      body: JSON.stringify({ emoji: ":eyes:" }),
    });
  });
});

describe("errors", () => {
  it.each([
    [403, /403 \(forbidden\).*file_comments:read \+ file_content:read/],
    [404, /404 \(not found\): wrong file key/],
    [500, /^Figma API 500 \(Internal Server Error\) — boom$/],
  ])("maps HTTP %i to a FigmaApiError without retrying", async (status, message) => {
    const { fetchImpl, calls } = scripted(
      () => new Response("boom", { status, statusText: "Internal Server Error" }),
    );
    const err = await new FigmaClient("t", fetchImpl).listComments(KEY).catch((e) => e);
    expect(err).toBeInstanceOf(FigmaApiError);
    expect(err.status).toBe(status);
    expect(err.message).toMatch(message);
    expect(calls).toHaveLength(1);
  });
});

describe("rate limiting (429)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for Retry-After seconds, then retries", async () => {
    const { fetchImpl, calls } = scripted(rateLimited("2"), ok({ comments: [] }));
    const result = new FigmaClient("t", fetchImpl).listComments(KEY);

    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it("without Retry-After, backs off 1s, 2s, 4s and then gives up", async () => {
    const { fetchImpl, calls } = scripted(
      rateLimited(),
      rateLimited(),
      rateLimited(),
      rateLimited(),
    );
    const result = new FigmaClient("t", fetchImpl).listComments(KEY);
    const assertion = expect(result).rejects.toMatchObject({
      name: "FigmaApiError",
      status: 429,
      message: expect.stringContaining("retries exhausted"),
    });

    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls).toHaveLength(4);
    await assertion;
  });

  it("falls back to backoff when Retry-After isn't a number of seconds", async () => {
    const { fetchImpl, calls } = scripted(rateLimited("soon"), ok({ comments: [] }));
    const result = new FigmaClient("t", fetchImpl).listComments(KEY);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });
});
