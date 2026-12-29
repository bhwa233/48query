CREATE TABLE `query_day_totals` (
	`stat_date` text PRIMARY KEY NOT NULL,
	`messages` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `query_image_total` (
	`id` integer PRIMARY KEY NOT NULL,
	`images` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `query_latest_images` (
	`image_id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`occurred_at` text NOT NULL,
	`position` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `query_latest_images_order` ON `query_latest_images` (occurred_at DESC,message_id DESC,`position`,`image_id`);--> statement-breakpoint
CREATE TABLE `query_member_totals` (
	`member_id` text PRIMARY KEY NOT NULL,
	`messages` integer NOT NULL,
	`replies` integer NOT NULL
);

--> statement-breakpoint
INSERT INTO query_member_totals
SELECT member_id, SUM(messages), SUM(CASE WHEN kind='reply' THEN messages ELSE 0 END)
FROM query_member_day_counts GROUP BY member_id;
--> statement-breakpoint
INSERT INTO query_day_totals
SELECT stat_date, SUM(messages) FROM query_member_day_counts s
JOIN query_members m ON m.id=s.member_id GROUP BY stat_date;
--> statement-breakpoint
-- 0014 changes the count in place, deleting the zero row afterwards.
-- Account for the delta once, even when a message changes day or type.
CREATE TRIGGER archive_counts_add AFTER INSERT ON query_member_day_counts BEGIN
  INSERT INTO query_member_totals VALUES(NEW.member_id, NEW.messages, NEW.messages*(NEW.kind='reply'))
    ON CONFLICT(member_id) DO UPDATE SET messages=messages+excluded.messages, replies=replies+excluded.replies;
  INSERT INTO query_day_totals SELECT NEW.stat_date, NEW.messages
    WHERE EXISTS(SELECT 1 FROM query_members WHERE id=NEW.member_id)
    ON CONFLICT(stat_date) DO UPDATE SET messages=messages+excluded.messages;
END;
--> statement-breakpoint
CREATE TRIGGER archive_counts_change AFTER UPDATE OF messages ON query_member_day_counts BEGIN
  UPDATE query_member_totals SET messages=messages+NEW.messages-OLD.messages,
    replies=replies+(NEW.messages-OLD.messages)*(NEW.kind='reply') WHERE member_id=NEW.member_id;
  UPDATE query_day_totals SET messages=messages+NEW.messages-OLD.messages WHERE stat_date=NEW.stat_date
    AND EXISTS(SELECT 1 FROM query_members WHERE id=NEW.member_id);
END;
--> statement-breakpoint
CREATE TRIGGER archive_counts_remove AFTER DELETE ON query_member_day_counts BEGIN
  UPDATE query_member_totals SET messages=messages-OLD.messages, replies=replies-OLD.messages*(OLD.kind='reply')
    WHERE member_id=OLD.member_id AND OLD.messages<>0;
  DELETE FROM query_member_totals WHERE member_id=OLD.member_id AND messages=0;
  UPDATE query_day_totals SET messages=messages-OLD.messages WHERE stat_date=OLD.stat_date AND OLD.messages<>0
    AND EXISTS(SELECT 1 FROM query_members WHERE id=OLD.member_id);
  DELETE FROM query_day_totals WHERE stat_date=OLD.stat_date AND messages=0;
END;
--> statement-breakpoint
-- One winner per image for the unfiltered archive. The occurrence primary key
-- already guarantees a single position per (message_id, image_id).
INSERT INTO query_latest_images
SELECT image_id, message_id, occurred_at, position FROM (
  SELECT o.*, ROW_NUMBER() OVER (PARTITION BY image_id ORDER BY occurred_at DESC, message_id DESC) AS rank
  FROM query_public_image_occurrences o JOIN query_members m ON m.id=o.member_id
) WHERE rank=1;
--> statement-breakpoint
INSERT INTO query_image_total SELECT 1, COUNT(*) FROM query_latest_images;
--> statement-breakpoint
CREATE TRIGGER archive_image_added AFTER INSERT ON query_latest_images BEGIN
  UPDATE query_image_total SET images=images+1 WHERE id=1;
END;
--> statement-breakpoint
CREATE TRIGGER archive_image_removed AFTER DELETE ON query_latest_images BEGIN
  UPDATE query_image_total SET images=images-1 WHERE id=1;
END;
--> statement-breakpoint
-- 0015 expresses changes to an occurrence as a delete followed by an insert.
CREATE TRIGGER archive_new_occurrence AFTER INSERT ON query_public_image_occurrences
WHEN EXISTS(SELECT 1 FROM query_members WHERE id=NEW.member_id) BEGIN
  INSERT INTO query_latest_images VALUES(NEW.image_id, NEW.message_id, NEW.occurred_at, NEW.position)
  ON CONFLICT(image_id) DO UPDATE SET message_id=excluded.message_id, occurred_at=excluded.occurred_at, position=excluded.position
  WHERE (excluded.occurred_at, excluded.message_id) > (occurred_at, message_id);
END;
--> statement-breakpoint
CREATE TRIGGER archive_removed_occurrence AFTER DELETE ON query_public_image_occurrences
WHEN EXISTS(SELECT 1 FROM query_latest_images WHERE image_id=OLD.image_id AND message_id=OLD.message_id) BEGIN
  DELETE FROM query_latest_images WHERE image_id=OLD.image_id;
  INSERT INTO query_latest_images
  SELECT image_id, message_id, occurred_at, position FROM query_public_image_occurrences o
  JOIN query_members m ON m.id=o.member_id WHERE image_id=OLD.image_id
  ORDER BY occurred_at DESC, message_id DESC LIMIT 1;
END;
--> statement-breakpoint
-- A guest author's directory entry can arrive after the messages. Refresh
-- only that member's days and affected images when directory visibility changes.
CREATE TRIGGER archive_member_added AFTER INSERT ON query_members BEGIN
  INSERT INTO query_day_totals SELECT stat_date, SUM(messages) FROM query_member_day_counts
    WHERE member_id=NEW.id GROUP BY stat_date
    ON CONFLICT(stat_date) DO UPDATE SET messages=messages+excluded.messages;
  INSERT INTO query_latest_images SELECT image_id, message_id, occurred_at, position
    FROM query_public_image_occurrences WHERE member_id=NEW.id
    ON CONFLICT(image_id) DO UPDATE SET message_id=excluded.message_id, occurred_at=excluded.occurred_at, position=excluded.position
    WHERE (excluded.occurred_at, excluded.message_id) > (occurred_at, message_id);
END;
--> statement-breakpoint
CREATE TRIGGER archive_member_removed AFTER DELETE ON query_members BEGIN
  UPDATE query_day_totals SET messages=messages-(SELECT SUM(s.messages) FROM query_member_day_counts s
    WHERE s.member_id=OLD.id AND s.stat_date=query_day_totals.stat_date)
    WHERE stat_date IN (SELECT stat_date FROM query_member_day_counts WHERE member_id=OLD.id);
  DELETE FROM query_day_totals WHERE messages=0;
  DELETE FROM query_latest_images WHERE image_id IN (SELECT image_id FROM query_public_image_occurrences WHERE member_id=OLD.id);
  INSERT INTO query_latest_images
  SELECT image_id, message_id, occurred_at, position FROM (
    SELECT o.*, ROW_NUMBER() OVER (PARTITION BY image_id ORDER BY occurred_at DESC, message_id DESC) AS rank
    FROM query_public_image_occurrences o JOIN query_members m ON m.id=o.member_id
    WHERE image_id IN (SELECT image_id FROM query_public_image_occurrences WHERE member_id=OLD.id)
  ) WHERE rank=1;
END;
