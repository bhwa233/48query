CREATE TABLE `query_member_day_counts` (
	`member_id` text NOT NULL,
	`stat_date` text NOT NULL,
	`kind` text NOT NULL,
	`type` text NOT NULL,
	`messages` integer NOT NULL,
	PRIMARY KEY(`member_id`, `stat_date`, `kind`, `type`)
);
--> statement-breakpoint
CREATE INDEX `query_member_day_counts_date` ON `query_member_day_counts` (`stat_date`,`member_id`);--> statement-breakpoint
CREATE INDEX `query_batches_completed` ON `query_batches` (`completed_at`) WHERE completed_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX `query_message_images_image` ON `query_message_images` (`image_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `query_messages_public_time` ON `query_messages` (`occurred_at`,`id`) WHERE kind IN ('text', 'image', 'video', 'reply', 'post') AND parse_status = 'parsed';--> statement-breakpoint
CREATE INDEX `query_messages_public_author_time` ON `query_messages` (`member_id`,`occurred_at`,`id`) WHERE kind IN ('text', 'image', 'video', 'reply', 'post') AND parse_status = 'parsed';

--> statement-breakpoint
-- Backfill existing archives before enabling incremental maintenance.
INSERT INTO query_member_day_counts (member_id, stat_date, kind, type, messages)
SELECT member_id, date(occurred_at, '+8 hours'), kind, type, COUNT(*)
FROM query_messages WHERE kind IN ('text', 'image', 'video', 'reply', 'post') AND parse_status = 'parsed' AND date(occurred_at, '+8 hours') IS NOT NULL
GROUP BY member_id, date(occurred_at, '+8 hours'), kind, type;
--> statement-breakpoint
CREATE TRIGGER query_member_day_counts_insert AFTER INSERT ON query_messages BEGIN
  INSERT INTO query_member_day_counts (member_id, stat_date, kind, type, messages)
  SELECT NEW.member_id, date(NEW.occurred_at, '+8 hours'), NEW.kind, NEW.type, 1
  WHERE NEW.kind IN ('text', 'image', 'video', 'reply', 'post') AND NEW.parse_status = 'parsed' AND date(NEW.occurred_at, '+8 hours') IS NOT NULL
  ON CONFLICT(member_id, stat_date, kind, type) DO UPDATE SET messages = messages + 1;
END;
--> statement-breakpoint
CREATE TRIGGER query_member_day_counts_delete AFTER DELETE ON query_messages BEGIN
  UPDATE query_member_day_counts SET messages = messages - 1 WHERE member_id = OLD.member_id AND stat_date = date(OLD.occurred_at, '+8 hours') AND kind = OLD.kind AND type = OLD.type AND OLD.kind IN ('text', 'image', 'video', 'reply', 'post') AND OLD.parse_status = 'parsed';
  DELETE FROM query_member_day_counts WHERE member_id = OLD.member_id AND stat_date = date(OLD.occurred_at, '+8 hours') AND kind = OLD.kind AND type = OLD.type AND messages = 0;
END;
--> statement-breakpoint
CREATE TRIGGER query_member_day_counts_update AFTER UPDATE OF member_id, occurred_at, kind, type, parse_status ON query_messages
WHEN OLD.member_id IS NOT NEW.member_id OR OLD.occurred_at IS NOT NEW.occurred_at OR OLD.kind IS NOT NEW.kind
  OR OLD.type IS NOT NEW.type OR OLD.parse_status IS NOT NEW.parse_status
BEGIN
  UPDATE query_member_day_counts SET messages = messages - 1 WHERE member_id = OLD.member_id AND stat_date = date(OLD.occurred_at, '+8 hours') AND kind = OLD.kind AND type = OLD.type AND OLD.kind IN ('text', 'image', 'video', 'reply', 'post') AND OLD.parse_status = 'parsed';
  DELETE FROM query_member_day_counts WHERE member_id = OLD.member_id AND stat_date = date(OLD.occurred_at, '+8 hours') AND kind = OLD.kind AND type = OLD.type AND messages = 0;
  INSERT INTO query_member_day_counts (member_id, stat_date, kind, type, messages)
  SELECT NEW.member_id, date(NEW.occurred_at, '+8 hours'), NEW.kind, NEW.type, 1
  WHERE NEW.kind IN ('text', 'image', 'video', 'reply', 'post') AND NEW.parse_status = 'parsed' AND date(NEW.occurred_at, '+8 hours') IS NOT NULL
  ON CONFLICT(member_id, stat_date, kind, type) DO UPDATE SET messages = messages + 1;
END;
