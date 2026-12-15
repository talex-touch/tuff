DROP INDEX IF EXISTS `uniq_local_ai_cli_sessions_conversation`;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_local_ai_cli_sessions_conv_provider` ON `local_ai_cli_sessions` (`conversation_id`, `provider`) WHERE `conversation_id` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `session_role` text DEFAULT 'peer' NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `parent_session_id` text;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `root_run_group_id` text;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `executor_kind` text;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `permission_ceiling` text DEFAULT 'review' NOT NULL;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `worktree_id` text;
--> statement-breakpoint
ALTER TABLE `conversation_workspaces` ADD `environment_id` text DEFAULT 'local' NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_conversation_workspaces_parent_session` ON `conversation_workspaces` (`parent_session_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_conversation_workspaces_run_group` ON `conversation_workspaces` (`root_run_group_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_tasks` (
  `id` text PRIMARY KEY NOT NULL,
  `run_group_id` text NOT NULL,
  `parent_session_id` text NOT NULL,
  `child_session_id` text,
  `awaits_parent_session_id` text,
  `objective` text NOT NULL,
  `executor_profile_id` text NOT NULL,
  `model_preference` text,
  `depends_on_json` text DEFAULT '[]' NOT NULL,
  `output_schema_json` text,
  `structured_output_json` text,
  `summary` text,
  `artifact_ids_json` text DEFAULT '[]' NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `hop_depth` integer DEFAULT 0 NOT NULL,
  `client_request_id` text,
  `latest_run_id` text,
  `attempt_count` integer DEFAULT 0 NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `completed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_orchestration_tasks_parent_request` ON `orchestration_tasks` (`parent_session_id`, `client_request_id`) WHERE `client_request_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_tasks_run_group_status` ON `orchestration_tasks` (`run_group_id`, `status`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_tasks_parent_status` ON `orchestration_tasks` (`parent_session_id`, `status`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_tasks_child_session` ON `orchestration_tasks` (`child_session_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_tasks_awaits_parent` ON `orchestration_tasks` (`awaits_parent_session_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_inbox_items` (
  `id` text PRIMARY KEY NOT NULL,
  `session_id` text NOT NULL,
  `task_id` text,
  `kind` text NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `payload_json` text NOT NULL,
  `answer_json` text,
  `created_at` integer NOT NULL,
  `resolved_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_inbox_status_created` ON `orchestration_inbox_items` (`status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_inbox_session_status` ON `orchestration_inbox_items` (`session_id`, `status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_inbox_task_status` ON `orchestration_inbox_items` (`task_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_board_items` (
  `scope_id` text NOT NULL,
  `key` text NOT NULL,
  `status` text DEFAULT 'open' NOT NULL,
  `summary` text DEFAULT '' NOT NULL,
  `owner_session_id` text,
  `claim_repo_branch` text,
  `unblocks_json` text DEFAULT '[]' NOT NULL,
  `artifact_ids_json` text DEFAULT '[]' NOT NULL,
  `updated_at` integer NOT NULL,
  PRIMARY KEY (`scope_id`, `key`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_orchestration_board_active_claim` ON `orchestration_board_items` (`claim_repo_branch`) WHERE `claim_repo_branch` IS NOT NULL AND `claim_repo_branch` != '' AND `status` NOT IN ('completed', 'cancelled');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_board_scope_updated` ON `orchestration_board_items` (`scope_id`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_board_owner` ON `orchestration_board_items` (`owner_session_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `orchestration_artifacts` (
  `id` text PRIMARY KEY NOT NULL,
  `session_id` text NOT NULL,
  `task_id` text,
  `kind` text NOT NULL,
  `title` text NOT NULL,
  `relative_path` text NOT NULL,
  `byte_size` integer NOT NULL,
  `sha256` text NOT NULL,
  `created_at` integer NOT NULL,
  `expires_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_artifacts_session_created` ON `orchestration_artifacts` (`session_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_artifacts_task` ON `orchestration_artifacts` (`task_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_artifacts_sha256` ON `orchestration_artifacts` (`sha256`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_orchestration_artifacts_expires` ON `orchestration_artifacts` (`expires_at`);
