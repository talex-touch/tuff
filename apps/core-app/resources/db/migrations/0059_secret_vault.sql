CREATE TABLE IF NOT EXISTS `secret_vault_entries` (
  `id` text PRIMARY KEY NOT NULL,
  `key_name` text NOT NULL,
  `label` text NOT NULL,
  `sensitivity` text NOT NULL,
  `approval_policy` text NOT NULL,
  `lease_ttl_seconds` integer DEFAULT 0 NOT NULL,
  `storage_backend` text NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `last_used_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_secret_vault_entries_key_name` ON `secret_vault_entries` (`key_name`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_secret_vault_entries_updated_at` ON `secret_vault_entries` (`updated_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `secret_vault_audit_logs` (
  `id` text PRIMARY KEY NOT NULL,
  `call_id` text NOT NULL,
  `caller` text NOT NULL,
  `action` text NOT NULL,
  `key_names_json` text NOT NULL,
  `decision` text NOT NULL,
  `status` text NOT NULL,
  `error_code` text,
  `duration_ms` integer NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_secret_vault_audit_logs_created_at` ON `secret_vault_audit_logs` (`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_secret_vault_audit_logs_caller` ON `secret_vault_audit_logs` (`caller`);
