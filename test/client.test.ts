// FigmaClient: request shape, error mapping and the 429 retry/backoff policy.
// Rate limiting matters most on Starter-plan files, where the budget is tiny,
// so any change to how the client waits or gives up must show up here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FigmaApiError, FigmaClient, FigmaRateLimitError } from "../src/figma/client.js";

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
const rateLimited = (retryAfter?: string, extra: Record<string, string> = {}) => () =>
  new Response("", {
    status: 429,
    headers: { ...extra, ...(retryAfter === undefined ? {} : { "retry-after": retryAfter }) },
  });

/** What Figma sends a View/Collab seat on a Starter-plan file once Tier 1's monthly cap is used up. */
const STARTER_CAP = { "x-figma-plan-tier": "starter", "x-figma-rate-limit-type": "low" };
const TEN_DAYS = String(10 * 24 * 60 * 60);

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
      name: "FigmaRateLimitError",
      status: 429,
      message: `Figma API 429 (rate limited) on GET /v1/files/${KEY}/comments. Gave up after 3 retries. Try again shortly.`,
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

  it("still waits out a Retry-After of exactly 30 seconds", async () => {
    const { fetchImpl, calls } = scripted(rateLimited("30"), ok({ comments: [] }));
    const result = new FigmaClient("t", fetchImpl).listComments(KEY);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual([]);
  });

  it("gives up once the waits in one call would add up to more than 30 seconds", async () => {
    // Each Retry-After is under the cap, but sleeping through all of them would
    // outlast a typical MCP client timeout.
    const { fetchImpl, calls } = scripted(rateLimited("20"), rateLimited("20"), ok({ comments: [] }));
    const result = new FigmaClient("t", fetchImpl).listComments(KEY);
    const assertion = expect(result).rejects.toMatchObject({
      name: "FigmaRateLimitError",
      message: expect.stringContaining("Gave up after 1 retries."),
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;
    expect(calls).toHaveLength(2);
  });

  it("fails fast on a longer Retry-After, saying which limit was hit and when it resets", async () => {
    // A used-up monthly cap answers with a Retry-After of days. Sleeping
    // through it would hang the tool call (this test would time out).
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const { fetchImpl, calls } = scripted(rateLimited(TEN_DAYS, STARTER_CAP));

    const err = await new FigmaClient("t", fetchImpl).getFile(KEY, 4).catch((e) => e);
    expect(calls).toHaveLength(1);
    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err).toBeInstanceOf(FigmaApiError);
    expect(err).toMatchObject({
      status: 429,
      info: {
        endpoint: `GET /v1/files/${KEY}`,
        retryAfterSec: 864_000,
        planTier: "starter",
        rateLimitType: "low",
      },
      resetAt: new Date("2026-12-10T12:00:00Z"),
    });
    expect(err.message).toMatchInlineSnapshot(`"Figma API 429 (rate limited) on GET /v1/files/FixtureKey123 — plan tier: starter, rate-limit type: low (View/Collab seat). Figma says retry in about 10 days (around 2026-12-10 12:00 UTC). On Starter plans, Figma allows up to 20 GET file / GET images requests a month for every seat, Full and Dev included. The limit follows the plan that owns the file; only a Full or Dev seat on a paid plan raises it to a per-minute limit."`);
  });

  it("mentions the monthly cap for every seat on Starter, Full seats included", async () => {
    const { fetchImpl } = scripted(
      rateLimited(TEN_DAYS, { "x-figma-plan-tier": "starter", "x-figma-rate-limit-type": "high" }),
    );
    const err = await new FigmaClient("t", fetchImpl).getFile(KEY, 4).catch((e) => e);
    expect(err.message).toContain("rate-limit type: high (Full/Dev seat)");
    expect(err.message).toContain("up to 20 GET file / GET images requests a month for every seat");
    expect(err.message).not.toContain("View and Collab seats get");
  });

  it("mentions the monthly cap for View/Collab seats on paid plans", async () => {
    const { fetchImpl } = scripted(
      rateLimited(TEN_DAYS, { "x-figma-plan-tier": "pro", "x-figma-rate-limit-type": "low" }),
    );
    const err = await new FigmaClient("t", fetchImpl).getImages(KEY, ["1:3"]).catch((e) => e);
    expect(err.message).toContain("View and Collab seats get up to 20 GET file / GET images requests a month");
  });

  it("doesn't mention a monthly cap for Full/Dev seats on paid plans", async () => {
    const { fetchImpl } = scripted(
      rateLimited(TEN_DAYS, { "x-figma-plan-tier": "pro", "x-figma-rate-limit-type": "high" }),
    );
    const err = await new FigmaClient("t", fetchImpl).getFile(KEY, 4).catch((e) => e);
    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err.message).not.toContain("a month");
  });

  it("only mentions the monthly cap for GET file and GET images", async () => {
    const { fetchImpl } = scripted(rateLimited("60", STARTER_CAP));
    const err = await new FigmaClient("t", fetchImpl).listComments(KEY).catch((e) => e);
    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err.message).toContain("rate-limit type: low (View/Collab seat)");
    expect(err.message).not.toContain("a month");
  });

  it("reads an HTTP-date Retry-After as seconds from now", async () => {
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const { fetchImpl } = scripted(rateLimited("Wed, 02 Dec 2026 12:00:00 GMT"));
    const err = await new FigmaClient("t", fetchImpl).getImages(KEY, ["1:3"]).catch((e) => e);
    expect(err).toBeInstanceOf(FigmaRateLimitError);
    expect(err.info).toMatchObject({ endpoint: `GET /v1/images/${KEY}`, retryAfterSec: 172_800 });
  });
});
