ALTER TABLE `conversation_workspaces` ADD `pinned` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `settled` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `archived` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `unread` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `snoozed_until` integer;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `pending_settle_on_turn_end` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `interaction_mode` text DEFAULT 'default' NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `provider_options_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `provider_instance_id` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_conversation_workspaces_organize` ON `conversation_workspaces` (`archived`, `settled`, `pinned`, `snoozed_until`);
--> statement-breakpoint
ALTER TABLE `orchestration_tasks` ADD `role` text;
--> statement-breakpoint
ALTER TABLE `orchestration_tasks` ADD `delivered_at` integer;
--> statement-breakpoint
ALTER TABLE `orchestration_tasks` ADD `recovery_policy` text DEFAULT 'fail_closed' NOT NULL;
--> statement-breakpoint
ALTER TABLE `orchestration_tasks` ADD `verification_policy_json` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD `scripts_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `tracked_folders_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `default_thread_env_mode` text DEFAULT 'local' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `default_model_selection_json` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD `auto_pull` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `icon_json` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_context_transfers` (
  `id` text PRIMARY KEY NOT NULL,
  `action` text NOT NULL,
  `source_session_id` text NOT NULL,
  `target_session_id` text NOT NULL,
  `source_point_json` text,
  `checkpoint_seq` integer,
  `status` text DEFAULT 'completed' NOT NULL,
  `summary` text,
  `artifact_ids_json` text DEFAULT '[]' NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_context_transfers_source` ON `orchestration_context_transfers` (`source_session_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_context_transfers_target` ON `orchestration_context_transfers` (`target_session_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_session_worktrees` (
  `session_id` text NOT NULL,
  `repo_root` text NOT NULL,
  `worktree_id` text NOT NULL,
  `worktree_path` text NOT NULL,
  `branch` text NOT NULL,
  `primary_flag` integer DEFAULT 0 NOT NULL,
  `created_at` integer NOT NULL,
  PRIMARY KEY (`session_id`, `repo_root`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_session_worktrees_worktree` ON `orchestration_session_worktrees` (`worktree_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_schedules` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text,
  `bound_session_id` text,
  `title` text NOT NULL,
  `prompt` text NOT NULL,
  `schedule_type` text NOT NULL,
  `schedule_json` text NOT NULL,
  `bind_to_current_thread` integer DEFAULT 0 NOT NULL,
  `fresh_session` integer DEFAULT 0 NOT NULL,
  `enabled` integer DEFAULT 1 NOT NULL,
  `executor_profile_id` text NOT NULL,
  `model_preference` text,
  `permission_ceiling` text DEFAULT 'review' NOT NULL,
  `environment_id` text DEFAULT 'local' NOT NULL,
  `next_run_at` integer,
  `last_run_at` integer,
  `last_run_session_id` text,
  `webhook_id` text,
  `client_request_id` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_orchestration_schedules_session_request` ON `orchestration_schedules` (`bound_session_id`, `client_request_id`) WHERE `client_request_id` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_orchestration_schedules_webhook_id` ON `orchestration_schedules` (`webhook_id`) WHERE `webhook_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_schedules_enabled_next` ON `orchestration_schedules` (`enabled`, `next_run_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_schedules_project` ON `orchestration_schedules` (`project_id`, `updated_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_webhook_deliveries` (
  `id` text PRIMARY KEY NOT NULL,
  `schedule_id` text NOT NULL,
  `replay_key` text,
  `coalesce_key` text,
  `status` text NOT NULL,
  `payload_hash` text NOT NULL,
  `received_at` integer NOT NULL,
  `expires_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_orchestration_webhook_replay` ON `orchestration_webhook_deliveries` (`schedule_id`, `replay_key`) WHERE `replay_key` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_webhook_coalesce` ON `orchestration_webhook_deliveries` (`schedule_id`, `coalesce_key`, `received_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_output_contracts` (
  `id` text PRIMARY KEY NOT NULL,
  `session_id` text NOT NULL,
  `run_id` text,
  `task_id` text,
  `schema_json` text NOT NULL,
  `submitted_json` text,
  `accepted` integer DEFAULT 0 NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_output_contracts_session` ON `orchestration_output_contracts` (`session_id`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_output_contracts_run` ON `orchestration_output_contracts` (`run_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_run_group_budgets` (
  `run_group_id` text PRIMARY KEY NOT NULL,
  `epoch` integer DEFAULT 0 NOT NULL,
  `auto_turn_count` integer DEFAULT 0 NOT NULL,
  `ping_pong_json` text DEFAULT '{}' NOT NULL,
  `policy_json` text,
  `total_input_tokens` integer DEFAULT 0 NOT NULL,
  `total_output_tokens` integer DEFAULT 0 NOT NULL,
  `estimated_cost_usd` real DEFAULT 0 NOT NULL,
  `max_tokens` integer,
  `max_cost_usd` real,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_environments` (
  `id` text PRIMARY KEY NOT NULL,
  `label` text NOT NULL,
  `endpoint_url` text,
  `access_ceiling` text DEFAULT 'read-only' NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `preferences_json` text DEFAULT '{}' NOT NULL,
  `token_key_ref` text,
  `last_seen_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_environments_status` ON `orchestration_environments` (`status`, `updated_at`);
