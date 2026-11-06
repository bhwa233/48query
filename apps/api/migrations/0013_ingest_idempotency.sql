CREATE TABLE `query_ingest_receipts` (
	`idempotency_key` text PRIMARY KEY NOT NULL,
	`payload_hash` text NOT NULL,
	`batch_id` text NOT NULL,
	`member_id` text NOT NULL,
	`messages_written` integer DEFAULT 0 NOT NULL,
	`recordings_written` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
