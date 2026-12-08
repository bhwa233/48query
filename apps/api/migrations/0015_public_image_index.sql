CREATE TABLE `query_public_image_occurrences` (
	`message_id` text NOT NULL,
	`image_id` text NOT NULL,
	`member_id` text NOT NULL,
	`occurred_at` text NOT NULL,
	`stat_date` text NOT NULL,
	`position` integer NOT NULL,
	`kind` text NOT NULL,
	`source_flags` integer NOT NULL,
	PRIMARY KEY(`message_id`, `image_id`)
);
--> statement-breakpoint
CREATE INDEX `query_public_images_member_date` ON `query_public_image_occurrences` (`member_id`,`stat_date`,`image_id`);--> statement-breakpoint
CREATE INDEX `query_public_images_date` ON `query_public_image_occurrences` (`stat_date`,`image_id`);--> statement-breakpoint
CREATE INDEX `query_public_images_image_time` ON `query_public_image_occurrences` (`image_id`,`occurred_at`,`message_id`);--> statement-breakpoint
CREATE INDEX `query_public_images_time` ON `query_public_image_occurrences` (`occurred_at`,`message_id`,`position`,`image_id`);--> statement-breakpoint
CREATE INDEX `query_messages_member_kind_time` ON `query_messages` (`member_id`,`kind`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `query_messages_room_time` ON `query_messages` (`room_id`,`occurred_at`) WHERE parse_status = 'parsed' AND sender_id = member_id AND (source_flags & 1) != 0 AND kind IN ('image', 'video');
--> statement-breakpoint
INSERT INTO query_public_image_occurrences (message_id, image_id, member_id, occurred_at, stat_date, position, kind, source_flags)
SELECT q.id, link.image_id, q.member_id, q.occurred_at, COALESCE(date(q.occurred_at, '+8 hours'), ''), link.position, q.kind, q.source_flags FROM query_message_images link JOIN query_messages q ON q.id = link.message_id WHERE q.kind IN ('text', 'image', 'video', 'reply', 'post') AND q.parse_status = 'parsed';
--> statement-breakpoint
CREATE TRIGGER query_public_images_link_insert AFTER INSERT ON query_message_images BEGIN
  INSERT INTO query_public_image_occurrences (message_id, image_id, member_id, occurred_at, stat_date, position, kind, source_flags)
  SELECT q.id, NEW.image_id, q.member_id, q.occurred_at, COALESCE(date(q.occurred_at, '+8 hours'), ''), NEW.position, q.kind, q.source_flags
  FROM query_messages q WHERE q.id = NEW.message_id AND q.kind IN ('text', 'image', 'video', 'reply', 'post') AND q.parse_status = 'parsed';
END;
--> statement-breakpoint
CREATE TRIGGER query_public_images_link_delete AFTER DELETE ON query_message_images BEGIN
  DELETE FROM query_public_image_occurrences WHERE message_id = OLD.message_id AND image_id = OLD.image_id;
END;
--> statement-breakpoint
CREATE TRIGGER query_public_images_link_update AFTER UPDATE ON query_message_images BEGIN
  DELETE FROM query_public_image_occurrences WHERE message_id = OLD.message_id AND image_id = OLD.image_id;
  INSERT INTO query_public_image_occurrences (message_id, image_id, member_id, occurred_at, stat_date, position, kind, source_flags)
  SELECT q.id, NEW.image_id, q.member_id, q.occurred_at, COALESCE(date(q.occurred_at, '+8 hours'), ''), NEW.position, q.kind, q.source_flags
  FROM query_messages q WHERE q.id = NEW.message_id AND q.kind IN ('text', 'image', 'video', 'reply', 'post') AND q.parse_status = 'parsed';
END;
--> statement-breakpoint
CREATE TRIGGER query_public_images_message_update AFTER UPDATE OF member_id, occurred_at, kind, parse_status, source_flags ON query_messages
WHEN OLD.member_id IS NOT NEW.member_id OR OLD.occurred_at IS NOT NEW.occurred_at OR OLD.kind IS NOT NEW.kind OR OLD.parse_status IS NOT NEW.parse_status OR OLD.source_flags IS NOT NEW.source_flags
BEGIN
  DELETE FROM query_public_image_occurrences WHERE message_id = OLD.id;
  INSERT INTO query_public_image_occurrences (message_id, image_id, member_id, occurred_at, stat_date, position, kind, source_flags)
  SELECT q.id, link.image_id, q.member_id, q.occurred_at, COALESCE(date(q.occurred_at, '+8 hours'), ''), link.position, q.kind, q.source_flags FROM query_message_images link JOIN query_messages q ON q.id = link.message_id WHERE q.kind IN ('text', 'image', 'video', 'reply', 'post') AND q.parse_status = 'parsed' AND q.id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER query_public_images_message_delete AFTER DELETE ON query_messages BEGIN
  DELETE FROM query_public_image_occurrences WHERE message_id = OLD.id;
END;
