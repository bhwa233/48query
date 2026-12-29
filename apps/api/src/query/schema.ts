import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const queryMembers = sqliteTable("query_members", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  pinyin: text("pinyin"),
  groupName: text("group_name").notNull(),
  team: text("team"),
  roomId: text("room_id"),
  channelId: text("channel_id"),
  serverId: text("server_id"),
  liveRoomId: text("live_room_id"),
  status: text("status").notNull().default("active"),
  updatedAt: text("updated_at").notNull(),
});

export const queryFollowerSnapshots = sqliteTable("query_follower_snapshots", {
  memberId: text("member_id").notNull().references(() => queryMembers.id),
  observedAt: text("observed_at").notNull(),
  followers: integer("followers").notNull(),
}, table => [primaryKey({ columns: [table.memberId, table.observedAt] })]);

export const queryMeleeSnapshots = sqliteTable("query_melee_snapshots", {
  id: text("id").primaryKey(), periodId: integer("period_id").notNull(), periodLabel: text("period_label").notNull(),
  observedAt: text("observed_at").notNull(), updatedAt: text("updated_at").notNull(),
  nextCursor: text("next_cursor"), complete: integer("complete", { mode: "boolean" }).notNull().default(false),
  limited: integer("limited", { mode: "boolean" }).notNull().default(false),
}, table => [index("query_melee_period_time").on(table.periodId, table.observedAt, table.id)]);

export const queryMeleeEntries = sqliteTable("query_melee_entries", {
  snapshotId: text("snapshot_id").notNull().references(() => queryMeleeSnapshots.id),
  memberId: text("member_id").notNull(), name: text("name").notNull(), rank: integer("rank").notNull(), score: integer("score").notNull(),
}, table => [primaryKey({ columns: [table.snapshotId, table.memberId] })]);

export const queryMessages = sqliteTable("query_messages", {
  id: text("id").primaryKey(),
  memberId: text("member_id").notNull(),
  occurredAt: text("occurred_at").notNull(),
  type: text("type").notNull(),
  text: text("text"),
  senderId: text("sender_id"),
  senderName: text("sender_name"),
  senderType: text("sender_type"),
  sourceJson: text("source_json"),
  roomOwnerId: text("room_owner_id"),
  roomId: text("room_id"),
  kind: text("kind").notNull().default("text"),
  question: text("question"),
  answer: text("answer"),
  source: text("source").notNull().default("room"),
  sourceFlags: integer("source_flags").notNull().default(1),
  parseStatus: text("parse_status").notNull().default("parsed"),
}, table => [index("query_messages_author_time").on(table.memberId, table.occurredAt, table.id), index("query_messages_kind_time").on(table.kind, table.occurredAt, table.id),
  index("query_messages_member_kind_time").on(table.memberId, table.kind, table.occurredAt),
  index("query_messages_room_time").on(table.roomId, table.occurredAt).where(sql`parse_status = 'parsed' AND sender_id = member_id AND (source_flags & 1) != 0 AND kind IN ('image', 'video')`),
  index("query_messages_public_time").on(table.occurredAt, table.id).where(sql`kind IN ('text', 'image', 'video', 'reply', 'post') AND parse_status = 'parsed'`),
  index("query_messages_public_author_time").on(table.memberId, table.occurredAt, table.id).where(sql`kind IN ('text', 'image', 'video', 'reply', 'post') AND parse_status = 'parsed'`),
]);

export const queryMemberDayCounts = sqliteTable("query_member_day_counts", {
  memberId: text("member_id").notNull(),
  statDate: text("stat_date").notNull(),
  kind: text("kind").notNull(),
  type: text("type").notNull(),
  messages: integer("messages").notNull(),
}, table => [primaryKey({ columns: [table.memberId, table.statDate, table.kind, table.type] }), index("query_member_day_counts_date").on(table.statDate, table.memberId)]);

export const queryPublicImageOccurrences = sqliteTable("query_public_image_occurrences", {
  messageId: text("message_id").notNull(),
  imageId: text("image_id").notNull(),
  memberId: text("member_id").notNull(),
  occurredAt: text("occurred_at").notNull(),
  statDate: text("stat_date").notNull(),
  position: integer("position").notNull(),
  kind: text("kind").notNull(),
  sourceFlags: integer("source_flags").notNull(),
}, table => [
  primaryKey({ columns: [table.messageId, table.imageId] }),
  index("query_public_images_member_date").on(table.memberId, table.statDate, table.imageId),
  index("query_public_images_date").on(table.statDate, table.imageId),
  index("query_public_images_image_time").on(table.imageId, table.occurredAt, table.messageId),
  index("query_public_images_time").on(table.occurredAt, table.messageId, table.position, table.imageId),
]);

export const queryImages = sqliteTable("query_images", {
  id: text("id").primaryKey(), sourceUrl: text("source_url").notNull(), galleryUrl: text("gallery_url"), thumbnailUrl: text("thumbnail_url"),
  width: integer("width"), height: integer("height"), status: text("status").notNull().default("pending"), updatedAt: text("updated_at").notNull(),
});
export const queryMessageImages = sqliteTable("query_message_images", {
  messageId: text("message_id").notNull().references(() => queryMessages.id), imageId: text("image_id").notNull().references(() => queryImages.id), position: integer("position").notNull(),
}, table => [primaryKey({ columns: [table.messageId, table.imageId] }), index("query_message_images_image").on(table.imageId, table.messageId)]);
export const queryVideos = sqliteTable("query_videos", {
  id: text("id").primaryKey(), sourceUrl: text("source_url").notNull(), galleryUrl: text("gallery_url"), thumbnailUrl: text("thumbnail_url"),
  bytes: integer("bytes"), status: text("status").notNull().default("pending"), skipReason: text("skip_reason"), updatedAt: text("updated_at").notNull(),
});
export const queryMessageVideos = sqliteTable("query_message_videos", {
  messageId: text("message_id").notNull().references(() => queryMessages.id), videoId: text("video_id").notNull().references(() => queryVideos.id), position: integer("position").notNull(),
}, table => [primaryKey({ columns: [table.messageId, table.videoId] })]);
export const querySourceSync = sqliteTable("query_source_sync", {
  memberId: text("member_id").notNull(), source: text("source").notNull(), stateJson: text("state_json").notNull(), updatedAt: text("updated_at").notNull(),
}, table => [primaryKey({ columns: [table.memberId, table.source] })]);

export const queryCollectorProgress = sqliteTable("query_collector_progress", {
  since: text("since").notNull(), memberId: text("member_id").notNull(),
  revision: integer("revision").notNull(), stateJson: text("state_json").notNull(), updatedAt: text("updated_at").notNull(),
}, table => [primaryKey({ columns: [table.since, table.memberId] })]);

export const queryRecordings = sqliteTable("query_recordings", {
  id: text("id").primaryKey(),
  memberId: text("member_id").notNull(),
  title: text("title"),
  occurredAt: text("occurred_at").notNull(),
  durationSeconds: integer("duration_seconds"),
  danmakuCount: integer("danmaku_count").notNull().default(0),
  danmakuStatus: text("danmaku_status").notNull().default("pending"),
  sourceJson: text("source_json"),
});

export const queryDailyStats = sqliteTable("query_daily_stats", {
  statDate: text("stat_date").primaryKey(),
  messages: integer("messages").notNull().default(0),
  activeMembers: integer("active_members").notNull().default(0),
  recordings: integer("recordings").notNull().default(0),
  danmaku: integer("danmaku").notNull().default(0),
  typeBreakdownJson: text("type_breakdown_json").notNull().default("[]"),
  updatedAt: text("updated_at").notNull(),
});

export const queryCollectorRuns = sqliteTable("query_collector_runs", {
  id: text("id").primaryKey(), statDate: text("stat_date").notNull(),
  startedAt: text("started_at").notNull(), completedAt: text("completed_at"), status: text("status").notNull(),
  totalMembers: integer("total_members").notNull().default(0), errorCount: integer("error_count").notNull().default(0),
}, table => [index("query_collector_runs_started").on(table.startedAt, table.id)]);

export const queryBatches = sqliteTable("query_batches", {
  id: text("id").primaryKey(),
  statDate: text("stat_date").notNull(),
  status: text("status").notNull(),
  startedAt: text("started_at").notNull(),
  completedAt: text("completed_at"),
  membersCovered: integer("members_covered").notNull().default(0),
  totalMembers: integer("total_members").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  errorMessage: text("error_message"),
  countsTracked: integer("counts_tracked", { mode: "boolean" }).notNull().default(false),
  runId: text("run_id").references(() => queryCollectorRuns.id), memberId: text("member_id"), phase: text("phase"),
}, table => [index("query_batches_run").on(table.runId, table.id), index("query_batches_completed").on(table.completedAt).where(sql`completed_at IS NOT NULL`)]);

export const queryBatchItems = sqliteTable("query_batch_items", {
  batchId: text("batch_id").notNull().references(() => queryBatches.id),
  kind: text("kind", { enum: ["message", "image", "video"] }).notNull(),
  itemId: text("item_id").notNull(),
}, table => [primaryKey({ columns: [table.batchId, table.kind, table.itemId] })]);

export const queryIngestReceipts = sqliteTable("query_ingest_receipts", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  payloadHash: text("payload_hash").notNull(),
  batchId: text("batch_id").notNull(),
  memberId: text("member_id").notNull(),
  messagesWritten: integer("messages_written").notNull().default(0),
  recordingsWritten: integer("recordings_written").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

export const querySyncState = sqliteTable("query_sync_state", {
  memberId: text("member_id").primaryKey(),
  messageCursor: text("message_cursor"),
  recordingCursor: text("recording_cursor"),
  updatedAt: text("updated_at").notNull(),
  lastError: text("last_error"),
});

// Unattributed catalog rows stay private until an original message verifies them.
export const queryCatalog = sqliteTable("query_catalog", {
  memberId: text("member_id").notNull(), id: text("id").notNull(), source: text("source").notNull(),
  rawJson: text("raw_json").notNull(), status: text("status").notNull(), updatedAt: text("updated_at").notNull(),
}, table => [primaryKey({ columns: [table.memberId, table.id] }), index("query_catalog_pending").on(table.memberId, table.source, table.status, table.updatedAt)]);

// Derived by migration 0016. Day totals and image pages include only members
// in the directory; archive coverage also includes unattributed authors.
export const queryMemberTotals = sqliteTable("query_member_totals", {
  memberId: text("member_id").primaryKey(),
  messages: integer("messages").notNull(),
  replies: integer("replies").notNull(),
});

export const queryDayTotals = sqliteTable("query_day_totals", {
  statDate: text("stat_date").primaryKey(),
  messages: integer("messages").notNull(),
});

export const queryLatestImages = sqliteTable("query_latest_images", {
  imageId: text("image_id").primaryKey(),
  messageId: text("message_id").notNull(),
  occurredAt: text("occurred_at").notNull(),
  position: integer("position").notNull(),
}, table => [index("query_latest_images_order").on(sql`occurred_at DESC`, sql`message_id DESC`, table.position, table.imageId)]);

export const queryImageTotal = sqliteTable("query_image_total", {
  id: integer("id").primaryKey(),
  images: integer("images").notNull(),
});

export const queryCacheVersion = sqliteTable("query_cache_version", {
  id: integer("id").primaryKey(),
  revision: integer("revision").notNull(),
});
