import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { drizzle } from "drizzle-orm/d1";
import { sql } from "drizzle-orm";
import { CollectionSourceSchema, ErrorSchema, QueryActivitySchema, QueryContentTotalsSchema, QueryImagePageSchema, QueryMessagePageSchema } from "@starter/shared/schemas";
import type { CollectionSource } from "@starter/shared";
import type { AppEnv } from "../env";
import { readMessages } from "./messages";

export const publicMessageFilter = "q.kind IN ('text', 'image', 'video', 'reply', 'post') AND q.parse_status = 'parsed'";
export const contentSourceFlags: Record<CollectionSource, number> = { room: 1, album: 2, essence: 4, posts: 8, post_images: 16, weibo: 32, room_posts: 64 };
const filters = z.object({ q: z.string().trim().max(100).optional(), memberId: z.string().trim().min(1).max(100).optional(), kind: z.enum(["text", "image", "video", "reply", "post"]).optional(), source: CollectionSourceSchema.optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const pageQuery = (maximum: number, initial: number) => filters.extend({ page: z.coerce.number().int().min(1).max(1_000_000).default(1), pageSize: z.coerce.number().int().min(1).max(maximum).default(initial) }).refine(value => !value.from || !value.to || value.from <= value.to, "The end date must follow the start date.");
const totalsQuery = filters.refine(value => !value.from || !value.to || value.from <= value.to, "The end date must follow the start date.");
const activityQuery = filters.omit({ from: true }).extend({ year: z.coerce.number().int().min(1970).max(9999).optional(), group: z.string().trim().max(100).optional(), team: z.string().trim().max(100).optional() });
const failure = { description: "Invalid query or unavailable archive.", content: { "application/json": { schema: ErrorSchema } } };
type Filter = z.infer<typeof filters> & { group?: string; team?: string };
type Row = Record<string, unknown>;
const joins = "query_messages q JOIN query_members m ON m.id = q.member_id LEFT JOIN query_members owner ON owner.id = q.room_owner_id";

// The existing cursor reader remains available to ingestion/legacy consumers.
// Each page and its clamped offset share one materialized total in a single
// statement. Empty result sets have total zero even for out-of-range requests.
const pageBounds = `bounds AS MATERIALIZED (
  SELECT total, (MIN(?, MAX(1, (total + ? - 1) / ?)) - 1) * ? AS start FROM totals
)`;
function pageArgs({ page, pageSize }: { page: number; pageSize: number }) {
  return [page, pageSize, pageSize, pageSize];
}

function unfiltered(input: Filter) {
  return !input.memberId && !input.kind && !input.from && !input.to && !input.source && !input.q && !input.group && !input.team;
}

function scope(input: Filter) {
  const clauses = [publicMessageFilter];
  const values: (string | number)[] = [];
  const add = (condition: string, value: string | number) => { clauses.push(condition); values.push(value); };
  if (input.q) { clauses.push("(instr(lower(COALESCE(q.text, '')), lower(?)) > 0 OR instr(lower(COALESCE(q.question, '')), lower(?)) > 0 OR instr(lower(COALESCE(q.answer, '')), lower(?)) > 0)"); values.push(input.q, input.q, input.q); }
  if (input.memberId) add("q.member_id = ?", input.memberId);
  if (input.kind === "image") clauses.push("EXISTS (SELECT 1 FROM query_message_images link WHERE link.message_id = q.id)");
  else if (input.kind) add("q.kind = ?", input.kind);
  if (input.source) add("(q.source_flags & ?) != 0", contentSourceFlags[input.source]);
  if (input.from) add("q.occurred_at >= ?", new Date(`${input.from}T00:00:00+08:00`).toISOString());
  if (input.to) add("q.occurred_at < ?", new Date(Date.parse(`${input.to}T00:00:00+08:00`) + 86400_000).toISOString());
  if (input.group) add("m.group_name = ?", input.group);
  if (input.team) add("m.team = ?", input.team);
  return { where: clauses.join(" AND "), values };
}

// The summary table is exact for date, member, kind and directory filters.
// Text, source flags and attachment-existence filters require original rows.
function summaryScope(input: Filter) {
  if (input.q || input.source || input.kind === "image") return null;
  const clauses = ["1 = 1"];
  const values: string[] = [];
  const add = (condition: string, value?: string) => {
    if (value) { clauses.push(condition); values.push(value); }
  };
  add("s.member_id = ?", input.memberId);
  add("s.kind = ?", input.kind);
  add("s.stat_date >= ?", input.from);
  add("s.stat_date <= ?", input.to);
  add("m.group_name = ?", input.group);
  add("m.team = ?", input.team);
  return { where: clauses.join(" AND "), values };
}
const summaryJoin = "query_member_day_counts s JOIN query_members m ON m.id = s.member_id";

function imageScope(input: Filter) {
  if (input.q) {
    const filter = scope(input);
    return { from: `${joins} JOIN query_message_images link ON link.message_id = q.id`, where: filter.where, values: filter.values, date: "date(q.occurred_at, '+8 hours')", time: "q.occurred_at", id: "q.id" };
  }
  const clauses = ["1 = 1"];
  const values: (string | number)[] = [];
  const add = (condition: string, value: string | number | undefined) => { if (value !== undefined && value !== "") { clauses.push(condition); values.push(value); } };
  add("link.member_id = ?", input.memberId);
  if (input.kind && input.kind !== "image") add("link.kind = ?", input.kind);
  if (input.source) add("(link.source_flags & ?) != 0", contentSourceFlags[input.source]);
  add("link.stat_date >= ?", input.from);
  add("link.stat_date <= ?", input.to);
  add("m.group_name = ?", input.group);
  add("m.team = ?", input.team);
  return { from: "query_public_image_occurrences link JOIN query_members m ON m.id = link.member_id", where: clauses.join(" AND "), values, date: "link.stat_date", time: "link.occurred_at", id: "link.message_id" };
}

function pagination(page: number, pageSize: number, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { page: Math.min(page, totalPages), pageSize, total, totalPages };
}

export function registerArchivePages(app: OpenAPIHono<AppEnv>) {
  app.openapi(createRoute({ method: "get", path: "/message-pages", request: { query: pageQuery(100, 20) }, responses: { 200: { description: "Directly addressable message page, newest first with ID tie-breaking.", content: { "application/json": { schema: QueryMessagePageSchema } } }, 400: failure, 503: failure } }), async c => {
    const input = c.req.valid("query"), db = c.env.APP_DB!, filter = scope(input);
    const index = input.memberId ? "query_messages_public_author_time" : "query_messages_public_time";
    const base = `FROM query_messages q INDEXED BY ${index} JOIN query_members m ON m.id = q.member_id WHERE ${filter.where}`;
    const summary = summaryScope(input);
    const global = unfiltered(input);
    const count = global ? "SELECT COALESCE(SUM(messages), 0) AS total FROM query_day_totals"
      : summary ? `SELECT COALESCE(SUM(s.messages), 0) AS total FROM ${summaryJoin} WHERE ${summary.where}`
      : `SELECT COUNT(*) AS total FROM query_messages q JOIN query_members m ON m.id = q.member_id WHERE ${filter.where}`;
    const countValues = summary?.values ?? filter.values;
    // Seek to the Beijing day containing the first row, then skip only the
    // newer messages within that day. Keep the upper bound open for older days.
    const deep = global && input.page > 1;
    const seek = deep ? `, days AS (
      SELECT stat_date, messages, SUM(messages) OVER (ORDER BY stat_date DESC) AS through FROM query_day_totals
    ), anchor AS MATERIALIZED (
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', stat_date, '+16 hours') AS until,
        start - (through - messages) AS skip FROM days CROSS JOIN bounds
      WHERE through > start AND through - messages <= start
    )` : "";
    const { results } = await db.prepare(`WITH totals AS MATERIALIZED (${count}), ${pageBounds}${seek},
      page AS MATERIALIZED (SELECT q.id, q.occurred_at ${base}
        ${deep ? "AND q.occurred_at < (SELECT until FROM anchor)" : ""}
        ORDER BY q.occurred_at DESC, q.id DESC LIMIT ?
        OFFSET ${deep ? "COALESCE((SELECT skip FROM anchor), 0)" : "(SELECT start FROM bounds)"})
      SELECT q.*, m.name AS member_name, owner.name AS room_owner_name, (SELECT total FROM bounds) AS total
      FROM page JOIN query_messages q ON q.id = page.id JOIN query_members m ON m.id = q.member_id
      LEFT JOIN query_members owner ON owner.id = q.room_owner_id ORDER BY page.occurred_at DESC, page.id DESC`)
      .bind(...countValues, ...pageArgs(input), ...filter.values, input.pageSize).all<Row>();
    const total = Number(results[0]?.total ?? 0);
    const data = await readMessages(drizzle(db), results);
    return c.json({ ok: true as const, data, pagination: pagination(input.page, input.pageSize, total) }, 200);
  });

  app.openapi(createRoute({ method: "get", path: "/image-pages", request: { query: pageQuery(120, 30) }, responses: { 200: { description: "Distinct image page; repeated attachments choose their newest matching message.", content: { "application/json": { schema: QueryImagePageSchema } } }, 400: failure, 503: failure } }), async c => {
    const input = c.req.valid("query"), db = c.env.APP_DB!, filter = imageScope(input);
    // A date or author filter can change which parent wins. Only use the
    // global index when every occurrence is eligible.
    const global = unfiltered(input);
    const source = global ? "query_latest_images" : "images";
    const ranked = global ? "" : `ranked AS (SELECT link.image_id, link.message_id, link.position, ${filter.time} AS occurred_at,
      ROW_NUMBER() OVER (PARTITION BY link.image_id ORDER BY ${filter.time} DESC, ${filter.id} DESC, link.position) AS occurrence
      FROM ${filter.from} WHERE ${filter.where}), images AS MATERIALIZED (SELECT * FROM ranked WHERE occurrence = 1),`;
    const count = global ? "SELECT images AS total FROM query_image_total WHERE id=1" : "SELECT COUNT(*) AS total FROM images";
    const { results } = await db.prepare(`WITH ${ranked} totals AS MATERIALIZED (${count}), ${pageBounds}
      SELECT image_id, message_id, (SELECT total FROM bounds) AS total FROM ${source}
      ORDER BY occurred_at DESC, message_id DESC, position, image_id LIMIT ? OFFSET (SELECT start FROM bounds)`)
      .bind(...filter.values, ...pageArgs(input), input.pageSize).all<Row>();
    const total = Number(results[0]?.total ?? 0);
    const ids = [...new Set(results.map(row => String(row.message_id)))];
    const orm = drizzle(db);
    const messages = new Map<string, Awaited<ReturnType<typeof readMessages>>[number]>();
    // D1 permits 100 bound parameters per statement. A 120-image page can span
    // 120 parent messages, so bound both parent and attachment reads in chunks.
    for (let offset = 0; offset < ids.length; offset += 80) {
      const batch = ids.slice(offset, offset + 80);
      const rows = await orm.all<Row>(sql`SELECT q.*, m.name AS member_name, owner.name AS room_owner_name FROM query_messages q JOIN query_members m ON m.id = q.member_id LEFT JOIN query_members owner ON owner.id = q.room_owner_id WHERE q.id IN (${sql.join(batch.map(id => sql`${id}`), sql`, `)})`);
      for (const message of await readMessages(orm, rows)) messages.set(message.id, message);
    }
    const data = results.flatMap(row => {
      const message = messages.get(String(row.message_id)), image = message?.images.find(item => item.id === row.image_id);
      return message && image ? [{ image, message }] : [];
    });
    return c.json({ ok: true as const, data, pagination: pagination(input.page, input.pageSize, total) }, 200);
  });

  app.openapi(createRoute({ method: "get", path: "/content-summary", request: { query: totalsQuery }, responses: { 200: { description: "Message and distinct-image totals for the selected content filters.", content: { "application/json": { schema: QueryContentTotalsSchema } } }, 400: failure, 503: failure } }), async c => {
    const input = c.req.valid("query"), db = c.env.APP_DB!, filter = scope(input), summary = summaryScope(input);
    const counts = unfiltered(input)
      ? db.prepare("SELECT COALESCE(SUM(s.messages), 0) AS messages, COUNT(*) AS members, COALESCE(SUM(s.replies), 0) AS replies FROM query_member_totals s JOIN query_members m ON m.id=s.member_id")
      : summary
      ? db.prepare(`SELECT COALESCE(SUM(s.messages), 0) AS messages, COUNT(DISTINCT s.member_id) AS members, COALESCE(SUM(CASE WHEN s.kind = 'reply' THEN s.messages ELSE 0 END), 0) AS replies FROM ${summaryJoin} WHERE ${summary.where}`).bind(...summary.values)
      : db.prepare(`SELECT COUNT(*) AS messages, COUNT(DISTINCT q.member_id) AS members, COALESCE(SUM(q.kind = 'reply'), 0) AS replies FROM ${joins} WHERE ${filter.where}`).bind(...filter.values);
    const pictures = imageScope(input);
    const imageCount = unfiltered(input) ? db.prepare("SELECT images FROM query_image_total WHERE id=1")
      : db.prepare(`SELECT COUNT(DISTINCT link.image_id) AS images FROM ${pictures.from} WHERE ${pictures.where}`).bind(...pictures.values);
    const [result, images] = await db.batch<Row>([counts, imageCount]);
    const row = result!.results[0];
    return c.json({ ok: true as const, data: { messages: Number(row?.messages ?? 0), members: Number(row?.members ?? 0), replies: Number(row?.replies ?? 0), images: Number(images!.results[0]?.images ?? 0) } }, 200);
  });

  app.openapi(createRoute({ method: "get", path: "/activity", request: { query: activityQuery }, responses: { 200: { description: "Full calendar-year archived activity, independent of list pagination.", content: { "application/json": { schema: QueryActivitySchema } } }, 400: failure, 503: failure } }), async c => {
    const input = c.req.valid("query"), db = c.env.APP_DB!;
    const asOf = input.to ?? new Date(Date.now() + 8 * 3600_000 - 86400_000).toISOString().slice(0, 10);
    const all = scope({ ...input, to: asOf });
    const summaryAll = summaryScope({ ...input, to: asOf });
    const yearsQuery = unfiltered({ ...input, to: undefined })
      ? db.prepare("SELECT DISTINCT CAST(substr(stat_date, 1, 4) AS INTEGER) AS year FROM query_day_totals WHERE stat_date <= ? ORDER BY year DESC").bind(asOf)
      : summaryAll
      ? db.prepare(`SELECT DISTINCT CAST(substr(s.stat_date, 1, 4) AS INTEGER) AS year FROM ${summaryJoin} WHERE ${summaryAll.where} ORDER BY year DESC`).bind(...summaryAll.values)
      : db.prepare(`SELECT DISTINCT CAST(strftime('%Y', q.occurred_at, '+8 hours') AS INTEGER) AS year FROM ${joins} WHERE ${all.where} ORDER BY year DESC`).bind(...all.values);
    const years = (await yearsQuery.all<{ year: number }>()).results.map(row => row.year);
    const year = input.year ?? years[0] ?? Number(asOf.slice(0, 4));
    const range = { ...input, from: `${year}-01-01`, to: asOf < `${year}-12-31` ? asOf : `${year}-12-31` };
    const filter = scope(range), summary = summaryScope(range);
    const daily = summary
      ? db.prepare(`SELECT s.stat_date AS date, SUM(s.messages) AS messages, SUM(CASE WHEN s.kind = 'reply' THEN s.messages ELSE 0 END) AS replies FROM ${summaryJoin} WHERE ${summary.where} GROUP BY s.stat_date ORDER BY s.stat_date`).bind(...summary.values)
      : db.prepare(`SELECT date(q.occurred_at, '+8 hours') AS date, COUNT(*) AS messages, SUM(q.kind = 'reply') AS replies FROM ${joins} WHERE ${filter.where} GROUP BY date ORDER BY date`).bind(...filter.values);
    const imageFilter = imageScope(range);
    const pictures = `FROM ${imageFilter.from} WHERE ${imageFilter.where}`;
    const result = await db.batch<Row>([
      daily,
      db.prepare(`SELECT ${imageFilter.date} AS date, COUNT(DISTINCT link.image_id) AS images ${pictures} GROUP BY date`).bind(...imageFilter.values),
      db.prepare(`SELECT COUNT(DISTINCT link.image_id) AS images ${pictures}`).bind(...imageFilter.values),
    ]);
    const imagesByDate = new Map(result[1]!.results.map(row => [String(row.date), Number(row.images)]));
    const days = result[0]!.results.map(row => ({ date: String(row.date), messages: Number(row.messages), images: imagesByDate.get(String(row.date)) ?? 0, replies: Number(row.replies) }));
    return c.json({ ok: true as const, data: { year, years: [...new Set([year, ...years])].toSorted((a, b) => b - a), asOf, days, totals: { messages: days.reduce((sum, day) => sum + day.messages, 0), images: Number(result[2]!.results[0]?.images ?? 0), replies: days.reduce((sum, day) => sum + day.replies, 0), activeDays: days.length } } }, 200);
  });
}
