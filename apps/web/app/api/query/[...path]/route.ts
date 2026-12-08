import { env, waitUntil } from "cloudflare:workers";

export const dynamic = "force-dynamic";

function failure(code: string, message: string, status: number, headers?: Record<string, string>) {
  return Response.json({ ok: false, error: { code, message } }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

// The existing API owns validation and data access. Only its public query
// endpoints cross this binding; client credentials and ingestion never do.
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!/^\/api\/query\/(?:overview|rankings|members(?:\/[A-Za-z0-9_-]{1,100})?|messages|message-pages|image-pages|content-summary|activity|melee|recordings)$/.test(url.pathname))
    return failure("not_found", "Query endpoint not found.", 404);
  if (!env.QUERY_API) return failure("api_unavailable", "Query API is not configured.", 503);
  const cacheable = request.method === "GET";
  const cacheUrl = new URL(url);
  cacheUrl.searchParams.sort();
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  cacheUrl.pathname = `/__query-cache/v1/${day}${url.pathname}`;
  const key = new Request(cacheUrl);
  const cache = cacheable ? await caches.open("public-query-v1").catch(() => undefined) : undefined;
  const cached = await cache?.match(key).catch(() => undefined);
  const freshFor = 300_000;
  if (cached && Date.now() - Number(cached.headers.get("X-Query-Cached-At")) < freshFor) {
    const fresh = new Response(cached.body, cached);
    fresh.headers.set("Cache-Control", "public, max-age=60");
    fresh.headers.set("X-Query-Cache", "HIT");
    return fresh;
  }
  const target = new URL(`${url.pathname}${url.search}`, "https://query.internal");
  async function fetchQuery(signal: AbortSignal) {
    try {
      const response = await env.QUERY_API.fetch(target.href, {
        method: request.method,
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal,
      });
      // A disconnected local service returns plain text rather than throwing.
      // Keep that infrastructure response within the public JSON error contract.
      if (!response.headers.get("Content-Type")?.includes("application/json")) {
        await response.body?.cancel();
        return failure("api_unavailable", "Query API is temporarily unavailable.", 503);
      }
      if (cache && response.ok) {
        const copy = new Response(response.clone().body, response);
        copy.headers.set("Cache-Control", "public, max-age=86400");
        copy.headers.set("X-Query-Cached-At", String(Date.now()));
        await cache.put(key, copy).catch(() => undefined);
      }
      return response;
    } catch {
      return failure("api_unavailable", "Query API is temporarily unavailable.", 503);
    }
  }
  if (cached) {
    waitUntil(fetchQuery(AbortSignal.timeout(15_000)).then(response => response.body?.cancel()));
    const stale = new Response(cached.body, cached);
    stale.headers.set("Cache-Control", "public, max-age=60");
    stale.headers.set("X-Query-Cache", "STALE");
    return stale;
  }
  return fetchQuery(AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
}

function methodNotAllowed() {
  return failure("method_not_allowed", "Only read-only queries are available.", 405, { Allow: "GET, HEAD" });
}

export { GET as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT, methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS };
