CREATE TABLE `query_cache_version` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL
);

--> statement-breakpoint
INSERT INTO query_cache_version VALUES (1, 0);
-- Coalesce simultaneous changes into one write per second. During the
-- changing second the API does not issue a reusable cache version.
--> statement-breakpoint
CREATE TRIGGER cache_members_insert AFTER INSERT ON query_members BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_members_update AFTER UPDATE ON query_members BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_members_delete AFTER DELETE ON query_members BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_messages_insert AFTER INSERT ON query_messages BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_messages_update AFTER UPDATE ON query_messages BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_messages_delete AFTER DELETE ON query_messages BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_message_images_insert AFTER INSERT ON query_message_images BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_message_images_update AFTER UPDATE ON query_message_images BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_message_images_delete AFTER DELETE ON query_message_images BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_message_videos_insert AFTER INSERT ON query_message_videos BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_message_videos_update AFTER UPDATE ON query_message_videos BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_message_videos_delete AFTER DELETE ON query_message_videos BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_images_insert AFTER INSERT ON query_images BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_images_update AFTER UPDATE ON query_images BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_images_delete AFTER DELETE ON query_images BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_videos_insert AFTER INSERT ON query_videos BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_videos_update AFTER UPDATE ON query_videos BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_videos_delete AFTER DELETE ON query_videos BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_source_sync_insert AFTER INSERT ON query_source_sync BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_source_sync_update AFTER UPDATE ON query_source_sync BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_source_sync_delete AFTER DELETE ON query_source_sync BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_follower_snapshots_insert AFTER INSERT ON query_follower_snapshots BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_follower_snapshots_update AFTER UPDATE ON query_follower_snapshots BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_follower_snapshots_delete AFTER DELETE ON query_follower_snapshots BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_recordings_insert AFTER INSERT ON query_recordings BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_recordings_update AFTER UPDATE ON query_recordings BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_recordings_delete AFTER DELETE ON query_recordings BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_melee_snapshots_insert AFTER INSERT ON query_melee_snapshots BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_melee_snapshots_update AFTER UPDATE ON query_melee_snapshots BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_melee_snapshots_delete AFTER DELETE ON query_melee_snapshots BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_batches_update AFTER UPDATE ON query_batches BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
--> statement-breakpoint
CREATE TRIGGER cache_batches_delete AFTER DELETE ON query_batches BEGIN
  UPDATE query_cache_version SET revision=unixepoch() WHERE id=1 AND revision<>unixepoch();
END;
