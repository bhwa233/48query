import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  start,
  freePort,
  apiDirectory,
  webDirectory,
} from "./lib/local-process.mjs";

const state = await mkdtemp(join(tmpdir(), "starter-smoke-"));
const servers = new Set();
function launch(args, options = {}) {
  const server = start(args, { ...options, env: { ...options.env, WRANGLER_REGISTRY_PATH: join(state, "registry"), MINIFLARE_REGISTRY_PATH: join(state, "registry") } });
  servers.add(server);
  return server;
}
async function close(server) {
  await server.stop();
  servers.delete(server);
}
async function cleanup() {
  await Promise.allSettled([...servers].map((server) => server.stop()));
  await rm(state, { recursive: true, force: true });
}
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    void cleanup().finally(() => process.exit(1));
  });
}
async function request(origin, path, status = 200, options = {}) {
  const response = await fetch(`${origin}${path}`, {
    signal: AbortSignal.timeout(20000),
    ...options,
  });
  const text = await response.text();
  assert.equal(response.status, status, `${path}: ${text.slice(0, 300)}`);
  return { response, text, json: () => JSON.parse(text) };
}
const post = (data, origin) => ({
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    ...(origin ? { Origin: origin } : {}),
  },
  body: JSON.stringify(data),
});

try {
  const webPort = await freePort();
  const webOrigin = `http://127.0.0.1:${webPort}`;
  const web = launch(["exec", "vinext", "dev", "--host", "127.0.0.1", "--port", String(webPort)], {
    cwd: webDirectory,
    env: { NEXT_PUBLIC_API_BASE_URL: "", NEXT_PUBLIC_SITE_URL: webOrigin },
  });
  await web.ready(`${webOrigin}/en`);
  const redirect = await request(webOrigin, "/", 308, { redirect: "manual" });
  assert.equal(
    new URL(redirect.response.headers.get("location"), webOrigin).pathname,
    "/en",
  );
  for (const [locale, lang] of [
    ["en", "en"],
    ["zh", "zh-CN"],
  ]) {
    const { text } = await request(webOrigin, `/${locale}`);
    assert.ok(text.includes(`lang="${lang}"`));
    assert.ok(
      !text.includes('id="note-title"'),
      "Standalone Web must not enable database forms",
    );
    const list = await request(webOrigin, `/${locale}/articles`);
    assert.ok(list.text.includes(`/${locale}/articles/welcome`));
    const article = await request(webOrigin, `/${locale}/articles/welcome`);
    assert.ok(article.text.includes("<article"));
    await request(webOrigin, `/${locale}/articles/missing`, 404);
    const missing = await request(webOrigin, `/${locale}/unknown`, 404);
    assert.ok(
      missing.text.includes(locale === "zh" ? "页面不存在" : "Page not found"),
    );
    assert.ok(missing.text.includes(`lang="${lang}"`));
  }
  for (const path of ["/robots.txt", "/sitemap.xml", "/favicon.svg"])
    await request(webOrigin, path);
  const unboundQuery = await request(webOrigin, "/api/query/rankings", 503);
  assert.equal(unboundQuery.json().error.code, "api_unavailable");
  const privateQuery = await request(webOrigin, "/api/query/ingest/state/smoke-member", 404);
  assert.equal(privateQuery.json().ok, false);
  await request(webOrigin, "/api/query/members", 405, post({}));
  const sitemap = await request(webOrigin, "/sitemap.xml");
  assert.ok(sitemap.text.includes("/zh/articles/welcome"));
  console.log(
    "PASS standalone Web: locales, redirects, content/MDX, localized 404, metadata routes",
  );
  await close(web);

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const baseArgs = [
    "exec",
    "wrangler",
    "dev",
    "--port",
    String(port),
    "--ip",
    "127.0.0.1",
    "--inspector-port",
    "0",
    "--persist-to",
    state,
    "--var",
    `CORS_ORIGINS:${webOrigin}`,
  ];
  const api = launch(baseArgs, { cwd: apiDirectory });
  await api.ready(`${origin}/api/health`);
  assert.equal(
    (await request(origin, "/api/health")).json().databaseConfigured,
    false,
  );
  for (const options of [{}, post({ title: "no binding" })]) {
    assert.equal(
      (await request(origin, "/api/notes", 503, options)).json().error.code,
      "database_not_configured",
    );
  }
  for (const path of ["message-pages", "image-pages", "activity", "content-summary"])
    assert.equal((await request(origin, `/api/query/${path}`, 503)).json().error.code, "database_not_configured");
  const echo = await request(
    origin,
    "/api/echo",
    200,
    post({ message: "  启动验证  " }, webOrigin),
  );
  assert.equal(echo.json().data.message, "启动验证");
  assert.equal(
    echo.response.headers.get("access-control-allow-origin"),
    webOrigin,
  );
  const denied = await request(origin, "/api/health", 200, {
    headers: { Origin: "https://untrusted.invalid" },
  });
  assert.equal(
    denied.response.headers.get("access-control-allow-origin"),
    null,
  );
  await request(origin, "/api/echo", 204, {
    method: "OPTIONS",
    headers: {
      Origin: webOrigin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  await request(origin, "/api/echo", 400, post({ message: " " }));
  await request(origin, "/api/echo", 400, { ...post({}), body: "{" });
  await request(origin, "/api/echo", 413, post({ message: "x".repeat(17000) }));
  const notFound = await request(origin, "/api/missing", 404);
  assert.equal(notFound.json().error.code, "not_found");
  await request(origin, "/docs");
  assert.ok((await request(origin, "/openapi.json")).json().paths["/api/echo"]);
  console.log(
    "PASS no-D1 API: echo, validation, JSON errors, body limit, CORS, docs, missing binding",
  );
  await close(api);

  const dbArgs = [...baseArgs, "--config", "wrangler.d1.jsonc"];
  dbArgs.push("--var", "INGEST_KEY:test-ingest-key");
  let database = launch(dbArgs, { cwd: apiDirectory });
  await database.ready(`${origin}/api/health`);
  assert.equal(
    (await request(origin, "/api/health")).json().databaseConfigured,
    true,
  );
  assert.equal(
    (await request(origin, "/api/notes", 503)).json().error.code,
    "database_not_initialized",
  );
  assert.equal((await request(origin, "/api/query/ingest/progress?since=2025-12-31T16%3A00%3A00.000Z", 503, { headers: { "X-Ingest-Key": "test-ingest-key" } })).json().error.code, "collector_progress_not_configured");
  await close(database);
  const migration = launch(
    [
      "exec",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "APP_DB",
      "--config",
      "wrangler.d1.jsonc",
      "--local",
      "--persist-to",
      state,
    ],
    { cwd: apiDirectory },
  );
  await migration.complete();
  servers.delete(migration);
  database = launch(dbArgs, { cwd: apiDirectory });
  await database.ready(`${origin}/api/health`);
  assert.deepEqual((await request(origin, "/api/notes")).json().data, []);
  const created = (
    await request(
      origin,
      "/api/notes",
      201,
      post({ title: "  isolated D1 regression  " }),
    )
  ).json().data;
  assert.equal(created.title, "isolated D1 regression");
  const notes = await request(origin, "/api/notes");
  assert.equal(notes.response.headers.get("cache-control"), "no-store");
  assert.ok(notes.json().data.some((note) => note.id === created.id));
  await request(origin, "/api/notes", 400, post({ title: "" }));
  await request(origin, "/api/query/ingest/unit", 401, post({}));
  const ingestUnit = {
    batchId: "smoke-batch",
    statDate: "2026-10-17",
    startedAt: "2026-10-18T00:00:00.000Z",
    member: { id: "smoke-member", name: "Smoke Member", pinyin: "smokemember", groupName: "SNH48", team: "Team SII", roomId: "smoke-room" },
    messages: [
      { id: "smoke-message", memberId: "smoke-member", occurredAt: "2026-10-17T12:00:00.000Z", senderId: "smoke-member", type: "POST_INFO", kind: "post", source: "posts", sourceFlags: 8, text: "smoke ingest full body", images: [{ id: "smoke-image", sourceUrl: "https://source.48.cn/smoke.png", status: "pending" }] },
      { id: "smoke-message-2", memberId: "smoke-member", occurredAt: "2026-10-17T12:00:00.000Z", type: "REPLY", kind: "reply", text: "smoke ingest two", question: "public smoke question", answer: "smoke ingest two" },
    ],
    recordings: [],
    messageCursor: null,
    recordingCursor: null,
    totalMembers: 1,
    membersCovered: 1,
    errorCount: 0,
  };
  const ingestOptions = { ...post(ingestUnit), headers: { ...post(ingestUnit).headers, "X-Ingest-Key": "test-ingest-key" } };
  const groupRun = { id: "smoke-group-run", statDate: ingestUnit.statDate, startedAt: ingestUnit.startedAt, completedAt: null, status: "running", totalMembers: 2, errorCount: 0 };
  const runOptions = value => ({ ...post(value), headers: { "Content-Type": "application/json", "X-Ingest-Key": "test-ingest-key" } });
  await request(origin, "/api/query/ingest/runs", 401, post(groupRun));
  await request(origin, "/api/query/ingest/runs", 200, runOptions(groupRun));
  const version = async () => (await request(origin, "/api/query/cache-version")).json().data;
  assert.equal(await version(), 0);
  const ingest = await request(origin, "/api/query/ingest/unit", 200, ingestOptions);
  assert.equal(ingest.json().data.messagesWritten, 2);
  assert.equal(ingest.response.headers.get("Cache-Control"), "no-store");
  await new Promise(resolve => setTimeout(resolve, 1100));
  const committedVersion = await version();
  assert.ok(committedVersion > 0, "A committed ingest must invalidate archive caches");
  const unchanged = await request(origin, "/api/query/ingest/unit", 200, ingestOptions);
  assert.equal(unchanged.response.headers.get("X-D1-Rows-Written"), "0", "Unchanged messages and attachments must not produce D1 row writes");
  assert.equal(await version(), committedVersion, "An unchanged retry must preserve the cache version");
  // A response can be lost after commit. Concurrent retries must return the
  // committed result, while a different body cannot reuse the operation key.
  const replay = { ...ingestUnit, idempotencyKey: "smoke-replay-key" };
  const replayOptions = runOptions(replay);
  const replays = await Promise.all([
    request(origin, "/api/query/ingest/unit", 200, replayOptions),
    request(origin, "/api/query/ingest/unit", 200, replayOptions),
  ]);
  assert.deepEqual(replays[0].json().data, replays[1].json().data);
  assert.ok(replays.some(result => result.response.headers.get("X-D1-Rows-Written") === "0"), "At least one concurrent retry must avoid all D1 writes");
  await request(origin, "/api/query/ingest/unit", 409, runOptions({ ...replay, errorCount: 1 }));
  await request(origin, "/api/query/ingest/unit", 400, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, recordings: [{ id: "excluded-recording" }] }) });
  const imageOptions = { headers: { "X-Ingest-Key": "test-ingest-key" } };
  // A killed runner must resume scoped cursors from D1. A stale writer cannot
  // rewind them, and a different date scope must never inherit completion.
  const progressPath = "/api/query/ingest/progress";
  const since = "2025-12-31T16:00:00.000Z";
  const scoped = { memberId: "smoke-member", since, revision: 0,
    sources: [{ source: "room", historyCursor: "older", historyDone: false, latestAt: "2026-10-17T00:00:00.000Z", latestIds: ["smoke-message"], incrementalCursor: null, pendingLatestAt: null, pendingLatestIds: [], status: "ok", lastError: null, lastSuccessAt: "2026-10-18T00:00:00.000Z", lastNonemptyAt: "2026-10-18T00:00:00.000Z" }],
    lastAttemptAt: "2026-10-18T00:00:00.000Z", lastIncrementalAt: "2026-10-18T00:00:00.000Z", lastHistoryAt: null, collectedAt: null, scopeComplete: false, errorCount: 0 };
  const saveProgress = value => ({ ...post(value), headers: { ...imageOptions.headers, "Content-Type": "application/json" } });
  assert.equal((await request(origin, progressPath, 200, saveProgress(scoped))).json().data.revision, 1);
  await request(origin, progressPath, 409, saveProgress(scoped));
  const readProgress = scope => `${progressPath}?since=${encodeURIComponent(scope)}`;
  const restored = (await request(origin, readProgress(since), 200, imageOptions)).json().data[0];
  assert.equal(restored.sources[0].historyCursor, "older");
  assert.equal(restored.revision, 1);
  assert.deepEqual((await request(origin, readProgress("2026-01-01T00:00:00.000Z"), 200, imageOptions)).json().data, []);
  const advanced = { ...restored, sources: [{ ...restored.sources[0], historyCursor: "oldest", status: "failed", failureCount: 3,
    skippedAt: "2026-10-18T01:00:00.000Z", lastError: "Repeated source outage" }] };
  assert.equal((await request(origin, progressPath, 200, saveProgress(advanced))).json().data.revision, 2);
  await request(origin, progressPath, 409, saveProgress(restored));
  // A lost response must permit an exact replay without weakening stale-writer
  // protection or accepting another payload under the same operation ID.
  const operation = { ...advanced, revision: 2, writeId: "af58d008-09e7-4ed2-9c9f-4ce6b7062128" };
  assert.equal((await request(origin, progressPath, 200, saveProgress(operation))).json().data.revision, 3);
  assert.equal((await request(origin, progressPath, 200, saveProgress(operation))).json().data.revision, 3);
  await request(origin, progressPath, 409, saveProgress({ ...operation, errorCount: 1 }));
  const skippedSource = (await request(origin, readProgress(since), 200, imageOptions)).json().data[0].sources[0];
  assert.equal(skippedSource.historyCursor, "oldest");
  assert.equal(skippedSource.failureCount, 3, "Failure counts must survive the real API and D1 JSON checkpoint round trip");
  assert.equal(skippedSource.skippedAt, "2026-10-18T01:00:00.000Z");
  assert.equal(skippedSource.historyDone, false);
  const mediaProgressPath = "/api/query/ingest/media-progress/video";
  const mediaState = { since, kind: "video", revision: 0, health: { status: "pending", lastError: "Source timeout",
    healthVersion: 1, enabledAt: "2026-10-18T00:00:00.000Z", failureKind: "transient", failureCount: 2,
    nextRetryAt: null, lastFailureRunId: "media-run-2" } };
  assert.equal((await request(origin, mediaProgressPath, 200, saveProgress(mediaState))).json().data.revision, 1);
  const mediaHealth = (await request(origin, `${mediaProgressPath}?since=${encodeURIComponent(since)}`, 200, imageOptions)).json().data;
  assert.equal(mediaHealth.health.failureCount, 2);
  assert.equal((await request(origin, readProgress(since), 200, imageOptions)).json().data.length, 1, "Media health must not appear as a member checkpoint");
  assert.deepEqual((await request(origin, "/api/query/ingest/state/smoke-member", 200, imageOptions)).json().data.sources, [], "Scoped progress must not replace all-history checkpoints");
  console.log("PASS scoped collector progress: durable resume, persisted source skips, scope isolation and stale writer rejection");
  const pendingEntry = { id: "a".repeat(64), source: "album", rawJson: JSON.stringify({ createTime: 1661327674734, bodys: { url: "https://source.48.cn/unverified.jpg" } }), status: "pending" };
  const catalogPath = "/api/query/ingest/catalog?memberId=smoke-member&source=album&limit=50";
  await request(origin, catalogPath, 401);
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, catalog: [pendingEntry], messageCursor: "older-catalog" }) });
  assert.equal((await request(origin, catalogPath, 200, imageOptions)).json().data[0].id, pendingEntry.id);
  const continuedEntry = { ...pendingEntry, rawJson: JSON.stringify({ format: "pocket48-album-lookup-v1", item: JSON.parse(pendingEntry.rawJson), originalCursors: { all: 1661327674734 } }) };
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, catalog: [continuedEntry], messageCursor: "older-catalog" }) });
  assert.equal((await request(origin, catalogPath, 200, imageOptions)).json().data[0].rawJson, continuedEntry.rawJson, "Updated original lookup cursors must survive a D1 upsert");
  assert.equal((await request(origin, "/api/query/ingest/state/smoke-member", 200, imageOptions)).json().data.messageCursor, "older-catalog");
  const lookupProgress = JSON.stringify({ format: "pocket48-album-lookup-v1", item: JSON.parse(pendingEntry.rawJson), originalCursors: { all: 1661327674734 } });
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, catalog: [{ ...pendingEntry, rawJson: lookupProgress }] }) });
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, catalog: [pendingEntry] }) });
  assert.equal((await request(origin, catalogPath, 200, imageOptions)).json().data[0].rawJson, lookupProgress, "Rediscovery must not reset a pending original's pagination progress");
  assert.equal((await request(origin, "/api/query/messages?q=unverified")).json().data.length, 0, "Unattributed queue entries must stay private");
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, catalog: [{ ...pendingEntry, status: "resolved" }] }) });
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, catalog: [pendingEntry] }) });
  assert.equal((await request(origin, catalogPath, 200, imageOptions)).json().data.length, 0, "Replayed discovery must not reopen a resolved item");
  console.log("PASS private catalog queue: authenticated, durable, unpublished and idempotent");
  const imageCache = (await request(origin, "/api/query/ingest/images/smoke-image", 200, imageOptions)).json().data;
  assert.equal(imageCache.status, "pending");
  await request(origin, "/api/query/ingest/images/smoke-image", 200, { ...post({ ...imageCache, status: "uploaded", galleryUrl: "https://gallery233.pages.dev/smoke.png" }), headers: { ...imageOptions.headers, "Content-Type": "application/json" } });
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, messages: [{ ...ingestUnit.messages[0], source: "essence", sourceFlags: 4, text: "smoke preview" }] }) });
  const imageResults = (await request(origin, "/api/query/messages?kind=image&source=essence")).json().data;
  assert.equal(imageResults.length, 1);
  assert.equal(imageResults[0].text, "smoke ingest full body", "a secondary-source preview must not replace the full post body");
  assert.equal(imageResults[0].images[0].galleryUrl, "https://gallery233.pages.dev/smoke.png");
  const firstPage = (await request(origin, "/api/query/messages?limit=1")).json();
  const secondPage = (await request(origin, `/api/query/messages?limit=1&before=${encodeURIComponent(firstPage.nextCursor)}`)).json();
  assert.notEqual(firstPage.data[0].id, secondPage.data[0].id, "same-timestamp messages must remain pageable");
  assert.equal(secondPage.nextCursor, null);
  const quoted = (await request(origin, "/api/query/messages?q=public%20smoke%20question")).json().data;
  assert.equal(quoted[0].id, "smoke-message-2");
  await request(origin, "/api/query/ingest/batches/smoke-batch/complete", 200, { ...post({ completedAt: "2026-10-18T00:01:00.000Z", membersCovered: 1, totalMembers: 1, errorCount: 0 }), headers: { "Content-Type": "application/json", "X-Ingest-Key": "test-ingest-key" } });
  const syncState = await request(origin, "/api/query/ingest/state/smoke-member", 200, { headers: { "X-Ingest-Key": "test-ingest-key" } });
  assert.equal(syncState.json().data.memberId, "smoke-member");
  const overview = await request(origin, "/api/query/overview?date=2026-10-17");
  assert.deepEqual(overview.json().data.totals, { messages: 2, activeMembers: 1, recordings: 0, danmaku: 0, images: 1, imageMessages: 1, replies: 1 });
  assert.equal(overview.json().coverage.status, "partial");
  const failedCollector = launch(
    ["--filter", "@starter/collector", "exec", "tsx", "../../tests/collector/failure.ts"],
    { env: { INGEST_API_URL: origin, INGEST_KEY: "test-ingest-key" } },
  );
  console.log(await failedCollector.complete());
  servers.delete(failedCollector);
  const members = (await request(origin, "/api/query/members")).json().data;
  assert.equal(members[0].id, "smoke-member");
  assert.deepEqual({ messages: members[0].messages, recordings: members[0].recordings }, { messages: 2, recordings: 0 });
  const memberDetail = (await request(origin, "/api/query/members/smoke-member")).json().data;
  assert.deepEqual({ messages: memberDetail.messages, recordings: memberDetail.recordings }, { messages: 2, recordings: 0 });
  const messageResults = (await request(origin, "/api/query/messages?q=smoke&limit=5")).json().data;
  assert.deepEqual(messageResults.map((item) => item.id).sort(), ["smoke-message", "smoke-message-2"]);
  // A replayed source page must not erase an uploaded video's URL/byte count;
  // oversized videos stay queryable without entering the retry queue forever.
  const video = { id: "smoke-video", sourceUrl: "https://source.48.cn/short.mp4", galleryUrl: "https://gallery233.pages.dev/short.mp4", status: "uploaded", bytes: 2048 };
  const videoMessage = { id: "smoke-video-message", memberId: "smoke-member", senderId: "smoke-member", roomId: "verified-smoke-room", type: "VIDEO", kind: "video", occurredAt: "2026-10-17T12:00:01.000Z", videos: [video] };
  const videoPage = { ...ingestUnit, messages: [videoMessage, { ...videoMessage, id: "smoke-large-video-message", videos: [{ ...video, id: "smoke-large-video", galleryUrl: null, status: "skipped", bytes: 60 * 1024 * 1024, skipReason: "too_large" }] }] };
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify(videoPage) });
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...videoPage, messages: [{ ...videoMessage, videos: [{ ...video, galleryUrl: null, status: "pending", bytes: null }] }] }) });
  const videoResults = (await request(origin, "/api/query/messages?kind=video")).json().data;
  assert.deepEqual(videoResults.find(message => message.id === videoMessage.id).videos[0], { ...video, thumbnailUrl: null, skipReason: null });
  assert.deepEqual((await request(origin, "/api/query/ingest/videos", 200, imageOptions)).json().data, []);
  // Pre-upload writes and retries must count each item once per batch, while
  // collecting the same saved content in another batch still counts there.
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...videoPage, batchId: "smoke-replayed-batch" }) });
  const batchCounts = launch(["exec", "wrangler", "d1", "execute", "APP_DB", "--config", "wrangler.d1.jsonc", "--local", "--persist-to", state,
    "--command", "SELECT batch_id, kind, COUNT(*) AS count FROM query_batch_items WHERE batch_id IN ('smoke-batch', 'smoke-replayed-batch') GROUP BY batch_id, kind ORDER BY batch_id, kind", "--json"], { cwd: apiDirectory });
  assert.deepEqual(JSON.parse(await batchCounts.complete())[0].results, [
    { batch_id: "smoke-batch", kind: "image", count: 1 },
    { batch_id: "smoke-batch", kind: "message", count: 4 },
    { batch_id: "smoke-batch", kind: "video", count: 2 },
    { batch_id: "smoke-replayed-batch", kind: "message", count: 2 },
    { batch_id: "smoke-replayed-batch", kind: "video", count: 2 },
  ]);
  servers.delete(batchCounts);
  console.log("PASS batch contents: idempotent message/media counts and isolation across batches");
  // One invocation owns multiple member/phase batches. Repeated content and
  // members must count once in its summary, without changing per-batch counts.
  for (const [id, phase, member] of [["group-a", "incremental", ingestUnit.member], ["group-b", "history", ingestUnit.member],
    ["group-c", "incremental", { ...ingestUnit.member, id: "second-group-member", name: "Second Member" }]]) {
    await request(origin, "/api/query/ingest/unit", 200, runOptions({ ...ingestUnit, batchId: id, runId: groupRun.id, phase, member,
      messages: id === "group-c" ? [] : ingestUnit.messages }));
  }
  await request(origin, "/api/query/ingest/runs", 200, runOptions({ ...groupRun, status: "bounded", completedAt: "2026-10-18T01:00:00.000Z" }));
  await request(origin, "/api/query/ingest/runs", 200, runOptions(groupRun));
  const runCounts = launch(["exec", "wrangler", "d1", "execute", "APP_DB", "--config", "wrangler.d1.jsonc", "--local", "--persist-to", state,
    "--command", "SELECT r.status, (SELECT COUNT(DISTINCT member_id) FROM query_batches WHERE run_id = r.id) AS members, (SELECT COUNT(DISTINCT i.item_id) FROM query_batch_items i JOIN query_batches b ON b.id = i.batch_id WHERE b.run_id = r.id AND i.kind = 'message') AS messages FROM query_collector_runs r WHERE r.id = 'smoke-group-run'", "--json"], { cwd: apiDirectory });
  assert.deepEqual(JSON.parse(await runCounts.complete())[0].results, [{ status: "bounded", members: 2, messages: 2 }]);
  servers.delete(runCounts);
  console.log("PASS collector task summary: member/phase grouping, unique counts and terminal status replay");
  const cacheRequest = (roomId, occurredAt = videoMessage.occurredAt) => ({ ...post({ scope: "room", roomId, assets: [{ id: video.id, occurredAt }] }), headers: { ...imageOptions.headers, "Content-Type": "application/json" } });
  const verified = (await request(origin, "/api/query/ingest/verified-media", 200, cacheRequest(videoMessage.roomId))).json().data;
  assert.deepEqual(verified.map(message => message.id), [videoMessage.id]);
  assert.deepEqual((await request(origin, "/api/query/ingest/verified-media", 200, cacheRequest("different-room"))).json().data, []);
  assert.deepEqual((await request(origin, "/api/query/ingest/verified-media", 200, cacheRequest(videoMessage.roomId, "2026-10-17T12:00:02.000Z"))).json().data, []);
  const postCache = memberId => ({ ...post({ scope: "posts", memberId, imageIds: ["smoke-image"] }), headers: { ...imageOptions.headers, "Content-Type": "application/json" } });
  assert.deepEqual((await request(origin, "/api/query/ingest/verified-media", 200, postCache("smoke-member"))).json().data.map(message => message.id), ["smoke-message"]);
  assert.deepEqual((await request(origin, "/api/query/ingest/verified-media", 200, postCache("another-member"))).json().data, []);
  const recordingResults = (await request(origin, "/api/query/recordings")).json().data;
  assert.deepEqual(recordingResults.map((item) => item.id).sort(), []);
  await request(origin, "/api/query/members/missing", 404);
  await request(origin, "/api/query/overview?date=invalid", 400);
  assert.ok((await request(origin, "/openapi.json")).json().paths["/api/query/overview"]);
  const largePage = launch(
    ["--filter", "@starter/collector", "exec", "tsx", "../../tests/collector/ingest.ts"],
    { env: { INGEST_API_URL: origin, INGEST_KEY: "test-ingest-key" } },
  );
  console.log(await largePage.complete());
  servers.delete(largePage);
  // Beijing midnight must include the start, exclude the next midnight, and
  // count two attachments once even after the message is replayed via essence.
  const rankingPage = { ...ingestUnit, batchId: "ranking-boundary", member: { id: "ranking-member", name: "Ranking Boundary", groupName: "Boundary", team: "Boundary team" }, messages: [
    { id: "ranking-before", memberId: "ranking-member", type: "TEXT", text: "before", occurredAt: "2024-01-01T15:59:59.999Z" },
    { id: "ranking-start", memberId: "ranking-member", type: "REPLY", kind: "reply", text: "start", occurredAt: "2024-01-01T16:00:00.000Z" },
    { id: "ranking-image", memberId: "ranking-member", type: "IMAGE", kind: "image", occurredAt: "2024-01-02T15:59:59.999Z", images: [
      { id: "ranking-image-a", sourceUrl: "https://source.48.cn/ranking-a.png" }, { id: "ranking-image-b", sourceUrl: "https://source.48.cn/ranking-b.png" },
    ] },
    { id: "ranking-end", memberId: "ranking-member", type: "TEXT", text: "end", occurredAt: "2024-01-02T16:00:00.000Z" },
  ] };
  const rankingOptions = { ...ingestOptions, body: JSON.stringify(rankingPage) };
  await request(origin, "/api/query/ingest/unit", 200, rankingOptions);
  await request(origin, "/api/query/ingest/unit", 200, { ...rankingOptions, body: JSON.stringify({ ...rankingPage, messages: [{ ...rankingPage.messages[2], source: "essence", sourceFlags: 4 }] }) });
  // A delayed replay must not replace a newer count. Cumulative archived text
  // retains members outside the selected range; truly empty members stay hidden.
  for (const followerSnapshot of [
    { count: 100, observedAt: "2026-10-17T00:00:00.000Z" },
    { count: 90, observedAt: "2026-10-18T00:00:00.000Z" },
    { count: 200, observedAt: "2026-10-16T00:00:00.000Z" },
  ]) await request(origin, "/api/query/ingest/unit", 200, { ...rankingOptions, body: JSON.stringify({ ...rankingPage, messages: [], followerSnapshot }) });
  const fanOnly = { ...rankingPage, member: { ...rankingPage.member, id: "fan-only", name: "Fan Only" }, messages: [], followerSnapshot: { count: 0, observedAt: "2026-10-18T01:00:00.000Z" } };
  await request(origin, "/api/query/ingest/unit", 200, { ...rankingOptions, body: JSON.stringify(fanOnly) });
  await request(origin, "/api/query/ingest/unit", 200, { ...rankingOptions, body: JSON.stringify(fanOnly) });
  await request(origin, "/api/query/ingest/unit", 400, { ...rankingOptions, body: JSON.stringify({ ...fanOnly, followerSnapshot: { count: 1, observedAt: "2099-01-01T00:00:00.000Z" } }) });
  const archivedText = { ...fanOnly, member: { ...fanOnly.member, id: "archived-text", name: "Archived Text" },
    messages: [{ id: "archived-text-message", memberId: "archived-text", type: "TEXT", text: "Historical text only", occurredAt: "2023-01-01T00:00:00.000Z" }] };
  await request(origin, "/api/query/ingest/unit", 200, { ...rankingOptions, body: JSON.stringify(archivedText) });
  const publicMembers = (await request(origin, "/api/query/members")).json().data;
  assert.equal(publicMembers.some(member => member.id === "fan-only"), false);
  assert.equal(publicMembers.some(member => member.id === "archived-text"), true);
  await request(origin, "/api/query/members/fan-only", 200);
  const dayRanking = (await request(origin, "/api/query/rankings?from=2024-01-02&to=2024-01-02&group=Boundary&team=Boundary%20team")).json().data;
  assert.deepEqual(dayRanking.totals, { messages: 2, activeMembers: 1, images: 2, replies: 1 });
  assert.deepEqual(dayRanking.dailyActivity, [{ date: "2024-01-02", count: 2 }]);
  assert.equal(dayRanking.members[0].activeDays, 1);
  assert.equal(dayRanking.members[0].images, 2);
  assert.equal(dayRanking.members[0].followers, 90);
  assert.equal(dayRanking.members.some(member => member.id === "fan-only"), false);
  assert.equal(dayRanking.members.find(member => member.id === "archived-text").followers, 0);
  assert.equal(dayRanking.members.find(member => member.id === "archived-text").messages, 0);
  assert.deepEqual(dayRanking.followersCoverage, { membersCovered: 2, earliestObservedAt: "2026-10-18T00:00:00.000Z", latestObservedAt: "2026-10-18T01:00:00.000Z" });
  const allFans = (await request(origin, "/api/query/rankings?from=2026-10-17&to=2026-10-18")).json().data;
  assert.equal(allFans.members.find(member => member.id === "smoke-member").followers, null);
  const expandedRanking = (await request(origin, "/api/query/rankings?from=2024-01-02&to=2024-01-03&group=Boundary")).json().data;
  assert.equal(expandedRanking.members[0].messages, 3);
  assert.equal(expandedRanking.members[0].activeDays, 2);
  assert.equal((await request(origin, "/api/query/rankings?from=2024-01-02&to=2024-01-03&group=Boundary&team=other")).json().data.members.length, 0);
  for (const range of ["from=2024-01-03&to=2024-01-02", "from=2024-01-01&to=2025-02-01", "from=2024-02-30&to=2024-03-01", "from=2099-01-01&to=2099-01-02"])
    await request(origin, `/api/query/rankings?${range}`, 400);
  console.log("PASS rankings: Beijing ranges, image deduplication, latest fan snapshots, unknown vs zero, cumulative archive eligibility and filter scope");
  // Page units differ: messages retain equal-time ID order, while images dedupe
  // across parent messages before slicing. Calendar totals must not sum daily
  // distinct-image counts when the same picture was posted on multiple days.
  const pageImage = id => ({ id: `page-${id}`, sourceUrl: `https://example.com/${id}.png` });
  const pageMessages = [
    { id: "page-a", memberId: "page-member", senderId: "page-member", type: "TEXT", text: "calendar first", occurredAt: "2024-02-28T15:59:59.000Z", images: [pageImage("a"), pageImage("b")] },
    { id: "page-b", memberId: "page-member", senderId: "page-member", type: "REPLY", kind: "reply", question: "calendar question", answer: "calendar answer", occurredAt: "2024-02-28T16:00:00.000Z", images: [pageImage("a"), pageImage("c")] },
    { id: "page-c", memberId: "page-member", senderId: "page-member", type: "TEXT", text: "calendar third", occurredAt: "2024-02-28T16:00:00.000Z", images: [pageImage("d")] },
  ];
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, batchId: "page-batch", member: { id: "page-member", name: "Calendar Member", groupName: "Calendar" }, messages: pageMessages, recordings: [] }) });
  // Compare the precomputed unfiltered path to the matching archive. All
  // fixtures here fit in one page, including the repeated cross-day picture.
  const archive = (await request(origin, "/api/query/message-pages?pageSize=100")).json();
  const totals = (await request(origin, "/api/query/content-summary")).json().data;
  assert.equal(archive.data.length, totals.messages);
  const archiveImages = (await request(origin, "/api/query/image-pages?pageSize=120")).json();
  assert.equal(archiveImages.data.length, totals.images);
  assert.equal(archiveImages.data.find(entry => entry.image.id === "page-a").message.id, "page-b");
  const older = (await request(origin, "/api/query/image-pages?to=2024-02-28&pageSize=120")).json();
  assert.equal(older.data.find(entry => entry.image.id === "page-a").message.id, "page-a");
  for (const page of [2, 3, 999]) {
    const deep = (await request(origin, `/api/query/message-pages?pageSize=2&page=${page}`)).json();
    const offset = (Math.min(page, Math.ceil(totals.messages / 2)) - 1) * 2;
    assert.deepEqual(deep.data, archive.data.slice(offset, offset + 2));
  }
  const pageQuery = "/api/query/message-pages?memberId=page-member&pageSize=2";
  const direct = (await request(origin, `${pageQuery}&page=2`)).json();
  assert.deepEqual(direct.data.map(message => message.id), ["page-a"]);
  assert.deepEqual(direct.pagination, { page: 2, pageSize: 2, total: 3, totalPages: 2 });
  assert.deepEqual((await request(origin, `${pageQuery}&page=1`)).json().data.map(message => message.id), ["page-c", "page-b"]);
  assert.equal((await request(origin, `${pageQuery}&page=999`)).json().pagination.page, 2);
  const picturesOne = (await request(origin, "/api/query/image-pages?memberId=page-member&pageSize=2&page=1")).json();
  const picturesTwo = (await request(origin, "/api/query/image-pages?memberId=page-member&pageSize=2&page=2")).json();
  assert.equal(picturesOne.pagination.total, 4);
  assert.deepEqual([...picturesOne.data, ...picturesTwo.data].map(entry => entry.image.id), ["page-d", "page-a", "page-c", "page-b"]);
  assert.equal(picturesOne.data[1].message.id, "page-b", "A duplicate picture chooses its newest matching parent");
  assert.deepEqual((await request(origin, "/api/query/content-summary?memberId=page-member&from=2024-02-29&to=2024-02-29")).json().data, { messages: 2, members: 1, images: 3, replies: 1 });
  const activity = (await request(origin, "/api/query/activity?memberId=page-member")).json().data;
  assert.equal(activity.year, 2024, "An archived member opens the last year with records");
  assert.deepEqual(activity.days, [{ date: "2024-02-28", messages: 1, images: 2, replies: 0 }, { date: "2024-02-29", messages: 2, images: 3, replies: 1 }]);
  assert.deepEqual(activity.totals, { messages: 3, images: 4, replies: 1, activeDays: 2 });
  assert.equal((await request(origin, "/api/query/activity?memberId=page-member&year=2023")).json().data.days.length, 0);
  assert.equal((await request(origin, "/api/query/message-pages?q=%27%20OR%201%3D1--")).json().pagination.total, 0);
  for (const invalid of ["page=0", "pageSize=0", "from=2024-02-30", "from=2024-03-01&to=2024-02-28"])
    await request(origin, `/api/query/message-pages?${invalid}`, 400);
  // Exercise D1's bound-parameter ceiling with one image per parent message.
  // A large gallery page must work when its metadata spans more than 100 IDs.
  const largeGalleryMessages = Array.from({ length: 120 }, (_, index) => ({ id: `large-page-${index}`, memberId: "large-page-member", senderId: "large-page-member", type: "TEXT", text: "large gallery", occurredAt: "2024-03-01T00:00:00.000Z", images: [{ id: `large-image-${index}`, sourceUrl: `https://example.com/large-${index}.png` }] }));
  for (let offset = 0; offset < largeGalleryMessages.length; offset += 25)
    await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit, batchId: `large-page-batch-${offset}`, member: { id: "large-page-member", name: "Large Gallery Member", groupName: "Calendar" }, messages: largeGalleryMessages.slice(offset, offset + 25), recordings: [] }) });
  const largeImages = (await request(origin, "/api/query/image-pages?memberId=large-page-member&pageSize=120")).json();
  assert.equal(largeImages.data.length, 120);
  assert.equal(new Set(largeImages.data.map(entry => entry.message.id)).size, 120);
  assert.equal((await request(origin, "/api/query/message-pages?memberId=large-page-member&pageSize=100")).json().data.length, 100);
  console.log("PASS archive pages/calendar: direct deep links, equal-time boundaries, distinct images, clamped pages, Beijing leap days and filtered totals");
  // Newly archived content today must already make its member selectable.
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit,
    member: { id: "today-only", name: "Today only", groupName: "Today" }, recordings: [],
    followerSnapshot: { count: 0, observedAt: new Date().toISOString() },
    messages: [{ id: "today-text", memberId: "today-only", type: "TEXT", text: "Today text", occurredAt: new Date().toISOString() }] }) });
  assert.equal((await request(origin, "/api/query/members")).json().data.find(member => member.id === "today-only").messages, 1);
  assert.equal((await request(origin, "/api/query/rankings?from=2024-01-02&to=2024-01-02&group=Today")).json().data.members[0].id, "today-only");
  // Empty proof survives D1, but new scoped content invalidates it immediately.
  const emptyProof = { ...scoped, memberId: "empty-proof", scopeComplete: true,
    sources: [{ ...scoped.sources[0], historyDone: true, historyCursor: null, latestAt: null, latestIds: [], status: "empty", lastNonemptyAt: null, emptyCheckedAt: "2026-10-18T00:00:00.000Z" }] };
  await request(origin, progressPath, 200, saveProgress(emptyProof));
  const readProof = async () => (await request(origin, readProgress(since), 200, imageOptions)).json().data.find(member => member.memberId === "empty-proof");
  assert.equal((await readProof()).sources[0].emptyCheckedAt, "2026-10-18T00:00:00.000Z");
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit,
    member: { id: "empty-proof", name: "New content after empty proof", groupName: "Proof" }, recordings: [],
    messages: [{ id: "proof-new-text", memberId: "empty-proof", type: "TEXT", text: "New scoped text", occurredAt: "2026-10-18T00:00:00.000Z" }] }) });
  assert.equal((await readProof()).sources[0].emptyCheckedAt, null);
  assert.equal((await readProof()).revision, 1, "Reading content evidence must not change checkpoint revision");
  console.log("PASS empty proof: real D1 persistence and immediate invalidation by archived content");
  for (const id of ["607515", "63566"]) await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify({ ...ingestUnit,
    member: { id, name: `Official ${id}`, groupName: "Official" }, recordings: [], messages: [{ id: `official-text-${id}`, memberId: id, type: "TEXT", text: "Archived text", occurredAt: "2023-01-01T00:00:00.000Z" }] }) });
  // Ranking pages and their cursor must commit together; a partial refresh must
  // not replace the last complete published snapshot.
  const meleePage = { snapshotId: "10000000-0000-4000-8000-000000000001", periodId: 426, periodLabel: "Synthetic official period", observedAt: "2026-10-17T00:00:00.000Z", cursor: null, nextCursor: "2", entries: [{ memberId: "607515", name: "Synthetic One", rank: 1, score: 100 }] };
  const saveMelee = page => ({ ...ingestOptions, body: JSON.stringify(page) });
  await request(origin, "/api/query/ingest/melee", 200, saveMelee(meleePage));
  assert.equal((await request(origin, "/api/query/melee")).json().data.snapshot.complete, false);
  assert.equal((await request(origin, "/api/query/ingest/melee/426", 200, imageOptions)).json().data.nextCursor, "2");
  await request(origin, "/api/query/ingest/melee", 200, saveMelee({ ...meleePage, cursor: "2", nextCursor: null, entries: [{ memberId: "88888888", name: "Empty Official", rank: 2, score: 95 }, { memberId: "63566", name: "Synthetic Two", rank: 3, score: 90 }] }));
  await request(origin, "/api/query/ingest/melee", 409, saveMelee({ ...meleePage, entries: [{ ...meleePage.entries[0], score: 999 }] }));
  const refreshMelee = { ...meleePage, snapshotId: "10000000-0000-4000-8000-000000000002", observedAt: "2026-10-18T00:00:00.000Z", entries: [{ ...meleePage.entries[0], score: 200 }] };
  await request(origin, "/api/query/ingest/melee", 200, saveMelee(refreshMelee));
  const publishedMelee = (await request(origin, "/api/query/melee?periodId=426")).json().data;
  assert.equal(publishedMelee.snapshot.complete, true);
  assert.equal("nextCursor" in publishedMelee.snapshot || "snapshotId" in publishedMelee.snapshot, false, "Public rankings must not expose private checkpoint identifiers");
  assert.equal(publishedMelee.entries.length, 2);
  assert.equal(publishedMelee.entries[0].score, 100);
  assert.equal(publishedMelee.entries[0].memberAvailable, true);
  assert.deepEqual(publishedMelee.entries.map(entry => entry.rank), [1, 3], "Filtering must preserve official ranks");
  assert.equal((await request(origin, "/api/query/ingest/melee/426", 200, imageOptions)).json().data.snapshotId, refreshMelee.snapshotId);
  await request(origin, "/api/query/ingest/melee", 200, saveMelee({ ...refreshMelee, cursor: "2", nextCursor: null, entries: [{ memberId: "88888888", name: "Empty Official", rank: 2, score: 195 }, { memberId: "63566", name: "Synthetic Two", rank: 3, score: 190 }] }));
  assert.equal((await request(origin, "/api/query/melee")).json().data.entries[0].score, 200);
  await request(origin, "/api/query/ingest/melee", 200, saveMelee({ ...meleePage, snapshotId: "10000000-0000-4000-8000-000000000003", observedAt: "2026-10-19T00:00:00.000Z", nextCursor: null, limited: true }));
  assert.equal((await request(origin, "/api/query/melee")).json().data.entries.length, 2, "A later limited response must not replace a complete ranking");
  assert.equal((await request(origin, "/api/query/ingest/melee/426", 200, imageOptions)).json().data.limited, true);
  assert.equal((await request(origin, "/api/query/melee?periodId=425")).json().data.snapshot, null);
  console.log("PASS weekly rankings: durable page resume, stale cursor rejection and atomic publication of complete refreshes");
  const datedMedia = { ...ingestUnit, messages: [{ id: "dated-media", memberId: "smoke-member", senderId: "smoke-member", type: "IMAGE", kind: "image", occurredAt: "2025-12-31T16:00:00.000Z", images: [{ id: "dated-media-image", sourceUrl: "https://source.48.cn/dated.png" }] }] };
  await request(origin, "/api/query/ingest/unit", 200, { ...ingestOptions, body: JSON.stringify(datedMedia) });
  const datedQueue = (await request(origin, `/api/query/ingest/images?since=${encodeURIComponent(since)}&afterId=`, 200, imageOptions)).json();
  assert.equal(datedQueue.since, since);
  assert.deepEqual(datedQueue.data.map(item => item.id), ["dated-media-image"], "Private queue includes the date boundary and excludes old ranking fixtures");
  console.log("PASS bounded dated media queue: eligible originals only, without rescanning public history");
  console.log(
    "PASS D1 API: uninitialized database, local migration, creation/readback, validation, no-store",
  );
  const previewPort = await freePort();
  const previewOrigin = `http://127.0.0.1:${previewPort}`;
  const preview = launch(
    [
      "exec",
      "wrangler",
      "dev",
      "--config",
      "dist/server/wrangler.json",
      "--port",
      String(previewPort),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      "0",
      "--persist-to",
      join(state, "preview"),
    ],
    { cwd: webDirectory },
  );
  await preview.ready(`${previewOrigin}/en`);
  for (const path of [
    "/en",
    "/zh",
    "/zh/articles",
    "/en/articles/welcome",
    "/sitemap.xml",
  ])
    await request(previewOrigin, path);
  const missingPreview = await request(previewOrigin, "/zh/unknown", 404);
  assert.ok(missingPreview.text.includes("页面不存在"));
  const html = (await request(previewOrigin, "/en")).text;
  const assets = [
    ...new Set(
      [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)(?:\?[^"]*)?)"/g)].map(
        (match) => match[1],
      ),
    ),
  ];
  assert.ok(assets.length > 0, "Built Worker must reference client assets");
  for (const asset of assets) await request(previewOrigin, asset);
  const proxied = await request(previewOrigin, "/api/query/messages?memberId=smoke-member&limit=1");
  const page = proxied.json();
  assert.equal(page.data.length, 1);
  assert.ok(page.nextCursor, "Same-origin queries must preserve pagination cursors");
  const next = await request(previewOrigin, `/api/query/messages?memberId=smoke-member&limit=1&before=${encodeURIComponent(page.nextCursor)}`);
  assert.notEqual(next.json().data[0].id, page.data[0].id);
  assert.equal(proxied.response.headers.get("cache-control"), "public, max-age=60, stale-while-revalidate=300");
  const cached = await request(previewOrigin, "/api/query/messages?limit=1&memberId=smoke-member");
  assert.equal(cached.response.headers.get("x-query-cache"), "HIT", "Equivalent public queries must use the Worker cache");
  assert.deepEqual(cached.json(), page);
  assert.equal((await request(previewOrigin, "/api/query/members/smoke-member")).json().data.id, "smoke-member");
  await request(previewOrigin, "/api/query/rankings?from=invalid", 400);
  assert.equal((await request(previewOrigin, "/api/query/melee")).json().ok, true);
  assert.equal((await request(previewOrigin, "/api/query/message-pages?memberId=page-member&page=2&pageSize=2")).json().data[0].id, "page-a");
  assert.equal((await request(previewOrigin, "/api/query/image-pages?memberId=page-member&pageSize=2")).json().pagination.total, 4);
  assert.equal((await request(previewOrigin, "/api/query/activity?memberId=page-member")).json().data.year, 2024);
  assert.equal((await request(previewOrigin, "/api/query/content-summary?memberId=page-member")).json().data.messages, 3);
  await request(previewOrigin, "/api/query/ingest/progress", 404, imageOptions);
  await request(previewOrigin, "/api/query/ingest/unit", 405, ingestOptions);
  console.log("PASS same-origin query binding: real D1, pagination, upstream errors/cache headers and private/write route isolation");
  console.log(
    `PASS built Web Worker: locales, MDX, 404 and ${assets.length} client assets`,
  );
} catch (error) {
  for (const server of servers) console.error(server.logs());
  throw error;
} finally {
  await cleanup();
}
