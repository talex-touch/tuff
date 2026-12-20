CREATE TABLE `catalog_app_prior_packs` (
  `pack_type` text NOT NULL,
  `pack_id` text NOT NULL,
  `pack_version` text NOT NULL,
  `catalog_version` integer NOT NULL,
  `revision` text NOT NULL,
  `last_reviewed_at` text NOT NULL,
  `review_cycle_days` integer NOT NULL,
  `next_reviewed_due_at` text NOT NULL,
  `etag` text,
  `payload_json` text NOT NULL,
  PRIMARY KEY (`pack_type`, `pack_id`, `pack_version`),
  FOREIGN KEY (`pack_type`, `pack_id`, `pack_version`) REFERENCES `catalog_packs` (`type`, `pack_id`, `version`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_catalog_app_prior_packs_version` ON `catalog_app_prior_packs` (`catalog_version`);
