// An in-memory stand-in for api.figma.com, passed to the server as its `fetch`.
// It serves the fixtures, records every request (so tests can assert that a
// dry run sent no write), and throws on anything it doesn't recognise so a
// test can never reach the real network by accident.

import {
  FILE_KEY,
  IMAGE_HOST,
  NULL_RENDER_NODE,
  comments,
  fileTree,
} from "../fixtures/figma.js";

export interface FakeRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

/** Return a Response to take over a request, or undefined to use the default route. */
export type Override = (req: FakeRequest) => Response | undefined | Promise<Response | undefined>;

export interface FakeFigma {
  fetch: typeof fetch;
  /** Every request received, in order. */
  requests: FakeRequest[];
  /** Requests that would change data in Figma (anything but GET). */
  writes(): FakeRequest[];
  /** Requests whose path matches, e.g. count(/^\/v1\/files\/[^/]+$/) for tree fetches. */
  count(pathPattern: RegExp, method?: string): number;
}

export const PNG_BYTES = new TextEncoder().encode("fake-png-bytes");

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function defaultRoute(req: FakeRequest): Response {
  const { method, url } = req;

  if (url.origin === IMAGE_HOST) {
    return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
  }
  if (url.origin !== "https://api.figma.com") {
    throw new Error(`Fake Figma: unexpected request to ${url.href}`);
  }

  const path = url.pathname;
  const fileKey = path.match(/^\/v1\/(?:files|images)\/([^/]+)/)?.[1];
  if (fileKey !== FILE_KEY) {
    return json({ status: 404, err: "Not found" }, 404);
  }

  if (method === "GET" && path === `/v1/files/${FILE_KEY}/comments`) {
    return json({ comments });
  }
  if (method === "GET" && path === `/v1/files/${FILE_KEY}`) {
    return json(fileTree);
  }
  if (method === "GET" && path === `/v1/images/${FILE_KEY}`) {
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
    const images = Object.fromEntries(
      ids.map((id) => [
        id,
        id === NULL_RENDER_NODE ? null : `${IMAGE_HOST}/render-${id.replace(":", "-")}.png`,
      ]),
    );
    return json({ err: null, images });
  }
  if (method === "GET" && /^\/v1\/files\/[^/]+\/comments\/[^/]+\/reactions$/.test(path)) {
    return json({ reactions: [], pagination: {} });
  }
  if (method === "POST" && path === `/v1/files/${FILE_KEY}/comments`) {
    const body = req.body as { message: string; comment_id?: string };
    return json({
      id: "9001",
      file_key: FILE_KEY,
      parent_id: body.comment_id ?? "",
      user: { handle: "token-owner" },
      created_at: "2026-11-30T12:00:00Z",
      message: body.message,
    });
  }
  if (method === "POST" && /^\/v1\/files\/[^/]+\/comments\/[^/]+\/reactions$/.test(path)) {
    return new Response("", { status: 200 }); // Figma returns an empty body here
  }

  throw new Error(`Fake Figma: no route for ${method} ${url.pathname}${url.search}`);
}

export function createFakeFigma(override?: Override): FakeFigma {
  const requests: FakeRequest[] = [];

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const req: FakeRequest = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: new URL(href),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(req);
    return (await override?.(req)) ?? defaultRoute(req);
  }) as typeof fetch;

  return {
    fetch: fetchImpl,
    requests,
    writes: () => requests.filter((r) => r.method !== "GET"),
    count: (pathPattern, method = "GET") =>
      requests.filter((r) => r.method === method && pathPattern.test(r.url.pathname)).length,
  };
}
