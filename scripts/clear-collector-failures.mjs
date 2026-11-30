import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const base = process.env.INGEST_API_URL?.replace(/\/$/, "");
const key = process.env.INGEST_KEY;
const directory = process.env.CLEANUP_BACKUP_DIR;
const since = new Date("2026-01-01T00:00:00+08:00").toISOString();
if (!base || !key || !directory) throw new Error("Cleanup requires ingestion configuration and a backup directory.");
async function request(path, body) {
  const response = await fetch(`${base}/api/query/ingest/progress${path}`, {
    method: body ? "POST" : "GET",
    headers: { "X-Ingest-Key": key, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Cleanup API returned HTTP ${response.status}; stop without overwriting conflicting progress.`);
  const result = await response.json();
  if (!result.ok) throw new Error("Cleanup API returned an unsuccessful response.");
  return result;
}
async function readAll() {
  const rows = [];
  let after;
  do {
    const page = await request(`?${new URLSearchParams({ since, ...(after ? { after } : {}) })}`);
    rows.push(...page.data);
    if (page.nextCursor && after && page.nextCursor <= after) throw new Error("Progress cursor did not advance.");
    after = page.nextCursor;
  } while (after);
  return rows;
}
const isFault = source => Boolean(source.lastError || source.failureKind || source.failureCount || source.skippedAt
  || source.nextRetryAt || source.recoveryAttempt || source.lastFailureRunId || source.lastFailureAt
  || source.historyError || source.historyRetryAt || source.status === "failed");
const clear = source => isFault(source) ? { ...source, status: "pending", lastError: null, failureKind: null,
  failureCount: 0, skippedAt: null, nextRetryAt: null, recoveryAttempt: 0,
  lastFailureRunId: null, lastFailureAt: null, historyError: null, historyRetryAt: null } : source;
const preserved = source => {
  const copy = { ...source };
  for (const field of ["status", "lastError", "failureKind", "failureCount", "skippedAt", "nextRetryAt", "recoveryAttempt",
    "lastFailureRunId", "lastFailureAt", "historyError", "historyRetryAt"]) delete copy[field];
  return copy;
};
await mkdir(directory, { recursive: true, mode: 0o700 });
const before = await readAll();
await writeFile(join(directory, "before.json"), JSON.stringify(before), { mode: 0o600 });
let membersCleared = 0;
let sourcesCleared = 0;
for (const progress of before) {
  const faults = progress.sources.filter(isFault).length;
  if (!faults && !progress.errorCount) continue;
  const sources = progress.sources.map(clear);
  assert.deepEqual(sources.map(preserved), progress.sources.map(preserved));
  await request("", { ...progress, sources, errorCount: 0, writeId: randomUUID() });
  membersCleared++;
  sourcesCleared += faults;
}
const after = await readAll();
await writeFile(join(directory, "after.json"), JSON.stringify(after), { mode: 0o600 });
assert.equal(after.length, before.length);
const original = new Map(before.map(row => [row.memberId, row]));
for (const progress of after) {
  const previous = original.get(progress.memberId);
  assert.ok(previous);
  assert.deepEqual(progress.sources.map(preserved), previous.sources.map(preserved));
  assert.equal(progress.sources.filter(isFault).length, 0);
  assert.equal(progress.errorCount, 0);
}
console.log(JSON.stringify({ event: "historical_failures_cleared", since, membersChecked: after.length, membersCleared, sourcesCleared }));
