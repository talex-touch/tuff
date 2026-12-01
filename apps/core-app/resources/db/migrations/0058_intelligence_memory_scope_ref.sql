ALTER TABLE `intelligence_memory_items` ADD COLUMN `scope_ref` text;
--> statement-breakpoint
CREATE INDEX `idx_intelligence_memory_items_scope_ref` ON `intelligence_memory_items` (`scope`, `scope_ref`);
