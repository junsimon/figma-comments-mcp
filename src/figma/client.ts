import type {
  Comment,
  CommentsResponse,
  FileResponse,
  ImagesResponse,
  Reaction,
} from "./types.js";

const BASE_URL = "https://api.figma.com";
const MAX_RETRIES = 3;

/**
 * Longest Retry-After (seconds) worth sleeping through. Figma's monthly caps
 * (up to 20 GET file / GET images a month on Starter plans for every seat, and
 * for View/Collab seats on every plan) answer with a Retry-After of days, so
 * anything longer than this fails fast with a FigmaRateLimitError instead of
 * hanging the tool call.
 */
export const MAX_RETRY_AFTER_SEC = 30;

export class FigmaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "FigmaApiError";
  }
}

/** What a 429 response told us, read from Figma's rate-limit headers. */
export interface RateLimitInfo {
  /** Method and path without the query string, e.g. "GET /v1/files/abc". */
  endpoint: string;
  /** Retry-After, in seconds. */
  retryAfterSec?: number;
  /** X-Figma-Plan-Tier: enterprise | org | pro | starter | student. */
  planTier?: string;
  /** X-Figma-Rate-Limit-Type: "low" (View/Collab seat) or "high" (Full/Dev seat). */
  rateLimitType?: string;
}

/** A 429 we won't (or can no longer) wait out. */
export class FigmaRateLimitError extends FigmaApiError {
  /** When Figma says the limit resets, if it sent a Retry-After. */
  readonly resetAt?: Date;

  constructor(
    readonly info: RateLimitInfo,
    opts: { now?: number; retries?: number } = {},
  ) {
    const now = opts.now ?? Date.now();
    super(rateLimitMessage(info, now, opts.retries), 429);
    this.name = "FigmaRateLimitError";
    if (info.retryAfterSec !== undefined) {
      this.resetAt = new Date(now + info.retryAfterSec * 1000);
    }
  }
}

/** "about 29 days (around 2026-12-29 14:05 UTC)" */
export function describeReset(retryAfterSec: number, now: number = Date.now()): string {
  const at = new Date(now + retryAfterSec * 1000).toISOString().slice(0, 16).replace("T", " ");
  return `${humanDuration(retryAfterSec)} (around ${at} UTC)`;
}

function humanDuration(sec: number): string {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} s`;
  const min = sec / 60;
  if (min < 90) return `about ${Math.round(min)} min`;
  const hours = min / 60;
  if (hours < 36) return `about ${Math.round(hours)} h`;
  return `about ${Math.round(hours / 24)} days`;
}

function rateLimitMessage(info: RateLimitInfo, now: number, retries?: number): string {
  const context: string[] = [];
  if (info.planTier) context.push(`plan tier: ${info.planTier}`);
  if (info.rateLimitType) {
    const seat =
      info.rateLimitType === "low" ? " (View/Collab seat)"
      : info.rateLimitType === "high" ? " (Full/Dev seat)"
      : "";
    context.push(`rate-limit type: ${info.rateLimitType}${seat}`);
  }

  let msg = `Figma API 429 (rate limited) on ${info.endpoint}`;
  if (context.length > 0) msg += ` — ${context.join(", ")}`;
  msg += ".";

  if (retries !== undefined) msg += ` Gave up after ${retries} retries.`;
  if (info.retryAfterSec !== undefined) {
    msg += ` Figma says retry in ${describeReset(info.retryAfterSec, now)}.`;
  } else {
    msg += " Try again shortly.";
  }

  // GET file and GET images are Tier 1. Figma caps Tier 1 at up to 20 requests
  // a month on Starter plans for every seat (Full and Dev included), and for
  // View/Collab seats on every plan. The plan is the one that owns the file.
  // https://developers.figma.com/docs/rest-api/rate-limits/
  const tier1 = /^GET \/v1\/(files|images)\/[^/]+$/.test(info.endpoint);
  if (tier1 && info.planTier === "starter") {
    msg +=
      " On Starter plans, Figma allows up to 20 GET file / GET images requests a month for" +
      " every seat, Full and Dev included. The limit follows the plan that owns the file;" +
      " only a Full or Dev seat on a paid plan raises it to a per-minute limit.";
  } else if (tier1 && info.rateLimitType === "low") {
    msg +=
      " View and Collab seats get up to 20 GET file / GET images requests a month on every" +
      " plan; a Full or Dev seat on a paid plan raises it to a per-minute limit.";
  }
  return msg;
}

/** Retry-After is seconds per Figma's docs; accept an HTTP date too, per RFC 9110. */
function parseRetryAfter(value: string | null, now: number): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, (date - now) / 1000) : undefined;
}

interface ReactionsResponse {
  reactions: Reaction[];
  pagination?: { next_page?: string | null };
}

export interface PostCommentBody {
  message: string;
  /** Root comment id when posting a reply. Must reference a root (top-level) comment. */
  comment_id?: string;
  client_meta?: unknown;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FigmaClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  // --- Reads ---

  async listComments(fileKey: string, asMarkdown = true): Promise<Comment[]> {
    const qs = asMarkdown ? "?as_md=true" : "";
    const data = await this.request<CommentsResponse>(
      `/v1/files/${encodeURIComponent(fileKey)}/comments${qs}`,
    );
    return data.comments ?? [];
  }

  async getFile(fileKey: string, depth = 0): Promise<FileResponse> {
    // Bound the tree depth: an unbounded fetch on a large file can exceed what
    // the connection will deliver and gets terminated (UND_ERR_SOCKET).
    const qs = depth > 0 ? `?depth=${depth}` : "";
    return this.request<FileResponse>(`/v1/files/${encodeURIComponent(fileKey)}${qs}`);
  }

  async getImages(
    fileKey: string,
    nodeIds: string[],
    scale = 2,
    format: "png" | "svg" | "jpg" | "pdf" = "png",
  ): Promise<ImagesResponse> {
    const params = new URLSearchParams({
      ids: nodeIds.join(","),
      scale: String(scale),
      format,
    });
    return this.request<ImagesResponse>(
      `/v1/images/${encodeURIComponent(fileKey)}?${params.toString()}`,
    );
  }

  async getReactions(fileKey: string, commentId: string): Promise<Reaction[]> {
    const reactions: Reaction[] = [];
    let cursor: string | null | undefined;
    do {
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const data = await this.request<ReactionsResponse>(
        `/v1/files/${encodeURIComponent(fileKey)}/comments/${encodeURIComponent(commentId)}/reactions${qs}`,
      );
      reactions.push(...(data.reactions ?? []));
      cursor = data.pagination?.next_page ?? null;
    } while (cursor);
    return reactions;
  }

  // --- Writes ---

  async postComment(fileKey: string, body: PostCommentBody): Promise<Comment> {
    return this.request<Comment>(
      `/v1/files/${encodeURIComponent(fileKey)}/comments`,
      { method: "POST", body },
    );
  }

  async postReaction(
    fileKey: string,
    commentId: string,
    emoji: string,
  ): Promise<unknown> {
    return this.request(
      `/v1/files/${encodeURIComponent(fileKey)}/comments/${encodeURIComponent(commentId)}/reactions`,
      { method: "POST", body: { emoji } },
    );
  }

  // --- Core request with error mapping + bounded 429 backoff ---

  private async request<T>(
    path: string,
    opts: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const url = `${BASE_URL}${path}`;
    const init: RequestInit = {
      method: opts.method ?? "GET",
      headers: {
        "X-Figma-Token": this.token,
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
    };

    let attempt = 0;
    let waitedMs = 0;
    while (true) {
      const res = await this.fetchImpl(url, init);

      if (res.status === 429) {
        const now = Date.now();
        const info: RateLimitInfo = {
          endpoint: `${init.method} ${path.split("?")[0]}`,
          retryAfterSec: parseRetryAfter(res.headers.get("retry-after"), now),
          planTier: res.headers.get("x-figma-plan-tier")?.trim() || undefined,
          rateLimitType: res.headers.get("x-figma-rate-limit-type")?.trim() || undefined,
        };
        // A monthly cap answers with a Retry-After of days: fail fast, don't hang.
        if (info.retryAfterSec !== undefined && info.retryAfterSec > MAX_RETRY_AFTER_SEC) {
          throw new FigmaRateLimitError(info, { now });
        }
        if (attempt >= MAX_RETRIES) {
          throw new FigmaRateLimitError(info, { now, retries: attempt });
        }
        const delay = info.retryAfterSec && info.retryAfterSec > 0
          ? info.retryAfterSec * 1000
          : 2 ** attempt * 1000;
        // Cap the whole call, not just each wait: several short Retry-Afters
        // in a row would otherwise outlast a typical MCP client timeout.
        if (waitedMs + delay > MAX_RETRY_AFTER_SEC * 1000) {
          throw new FigmaRateLimitError(info, { now, retries: attempt });
        }
        attempt += 1;
        waitedMs += delay;
        await sleep(delay);
        continue;
      }

      if (!res.ok) {
        throw new FigmaApiError(await this.errorMessage(res), res.status);
      }

      // Some write endpoints return empty bodies.
      const text = await res.text();
      return (text ? JSON.parse(text) : {}) as T;
    }
  }

  private async errorMessage(res: Response): Promise<string> {
    let detail = "";
    try {
      const body = await res.text();
      detail = body ? ` — ${body.slice(0, 300)}` : "";
    } catch {
      /* ignore */
    }

    switch (res.status) {
      case 403:
        return (
          "Figma API 403 (forbidden): token is invalid/expired or missing a required scope " +
          "(need file_comments:read + file_content:read; file_comments:write for write tools)." +
          detail
        );
      case 404:
        return (
          "Figma API 404 (not found): wrong file key, or the token's account cannot access this file. " +
          "Check the file key and that the file is shared with the token owner." +
          detail
        );
      default:
        return `Figma API ${res.status} (${res.statusText})${detail}`;
    }
  }
}
