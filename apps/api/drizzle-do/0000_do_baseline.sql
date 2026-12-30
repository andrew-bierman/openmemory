CREATE TABLE `consumed_share_intents` (
	`request_id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `daily_usage_counters` (
	`day_utc` text NOT NULL,
	`metric` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`day_utc`, `metric`)
);
--> statement-breakpoint
CREATE TABLE `dream_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`origin` text DEFAULT 'deterministic' NOT NULL,
	`confidence` real DEFAULT 0.8 NOT NULL,
	`summary` text NOT NULL,
	`payload_json` text NOT NULL,
	`rollback_json` text,
	`created_at` text NOT NULL,
	`applied_at` text,
	`reverted_at` text
);
--> statement-breakpoint
CREATE INDEX `dream_proposals_run_idx` ON `dream_proposals` (`run_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `dream_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`use_ai` integer DEFAULT 0 NOT NULL,
	`ai_used` integer DEFAULT 0 NOT NULL,
	`ai_model` text,
	`ai_fallback_reason` text,
	`analyzed_memory_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`applied_at` text,
	`reverted_at` text,
	`lens_id` text,
	`non_destructive` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `dream_runs_created_at_idx` ON `dream_runs` ("created_at" desc);--> statement-breakpoint
CREATE TABLE `edges` (
	`source_id` text NOT NULL,
	`target_id` text NOT NULL,
	`relationship` text NOT NULL,
	`weight` real NOT NULL,
	`metadata_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`valid_from` text,
	`valid_until` text,
	PRIMARY KEY(`source_id`, `relationship`, `target_id`)
);
--> statement-breakpoint
CREATE INDEX `edges_source_id_idx` ON `edges` (`source_id`);--> statement-breakpoint
CREATE INDEX `edges_target_id_idx` ON `edges` (`target_id`);--> statement-breakpoint
CREATE INDEX `edges_valid_until_idx` ON `edges` (`valid_until`);--> statement-breakpoint
CREATE INDEX `edges_weight_order_idx` ON `edges` ("weight" desc,"created_at" desc,`source_id`,`relationship`,`target_id`);--> statement-breakpoint
CREATE TABLE `graph_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`memory_id` text NOT NULL,
	`target_id` text,
	`relationship` text,
	`cause` text NOT NULL,
	`ref_id` text,
	`record_json` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `graph_revisions_memory_idx` ON `graph_revisions` (`memory_id`,`id`);--> statement-breakpoint
CREATE INDEX `graph_revisions_target_idx` ON `graph_revisions` (`target_id`,`id`);--> statement-breakpoint
CREATE TABLE `graph_sandboxes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`seeded_memory_count` integer DEFAULT 0 NOT NULL,
	`seeded_edge_count` integer DEFAULT 0 NOT NULL,
	`forked_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `graph_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text,
	`reason` text NOT NULL,
	`trigger` text,
	`r2_key` text NOT NULL,
	`memory_count` integer NOT NULL,
	`edge_count` integer NOT NULL,
	`bytes` integer NOT NULL,
	`graph_version` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `graph_snapshots_reason_created_idx` ON `graph_snapshots` (`reason`,"created_at" desc);--> statement-breakpoint
CREATE TABLE `ingestion_generation` (
	`id` integer PRIMARY KEY NOT NULL,
	`generation` integer NOT NULL,
	CONSTRAINT "ingestion_generation_single_row" CHECK(id = 1)
);
--> statement-breakpoint
CREATE TABLE `ingestion_jobs` (
	`source_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`input_json` text NOT NULL,
	`metadata_json` text NOT NULL,
	`result_json` text,
	`error_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`completed_at` text
);
--> statement-breakpoint
CREATE INDEX `ingestion_jobs_status_updated_idx` ON `ingestion_jobs` (`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `lens_assignments` (
	`lens_id` text NOT NULL,
	`memory_id` text NOT NULL,
	`included` integer NOT NULL,
	`created_at` text NOT NULL,
	`derived` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`lens_id`, `memory_id`)
);
--> statement-breakpoint
CREATE INDEX `lens_assignments_memory_idx` ON `lens_assignments` (`memory_id`);--> statement-breakpoint
CREATE TABLE `memories` (
	`id` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL,
	`source` text NOT NULL,
	`conversation_id` text,
	`tags_json` text NOT NULL,
	`metadata_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`type` text DEFAULT 'fact' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`is_latest` integer DEFAULT 1 NOT NULL,
	`confidence` real DEFAULT 0.8 NOT NULL,
	`importance` real DEFAULT 0.5 NOT NULL,
	`valid_from` text,
	`valid_until` text,
	`superseded_at` text,
	`supersedes_id` text,
	`access_count` integer DEFAULT 0 NOT NULL,
	`last_accessed_at` text,
	`utility_q` real,
	`entity_ids_json` text DEFAULT '[]' NOT NULL,
	`forgotten_at` text,
	`forget_reason` text,
	`signals_count` integer GENERATED ALWAYS AS ((json_array_length(tags_json) + json_array_length(entity_ids_json))) VIRTUAL
);
--> statement-breakpoint
CREATE INDEX `memories_created_at_idx` ON `memories` (`created_at`);--> statement-breakpoint
CREATE INDEX `memories_conversation_id_idx` ON `memories` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `memories_status_latest_idx` ON `memories` (`status`,`is_latest`);--> statement-breakpoint
CREATE INDEX `memories_valid_until_idx` ON `memories` (`valid_until`);--> statement-breakpoint
CREATE INDEX `memories_superseded_at_idx` ON `memories` (`superseded_at`);--> statement-breakpoint
CREATE INDEX `memories_updated_order_idx` ON `memories` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `memories_created_order_idx` ON `memories` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `memories_type_order_idx` ON `memories` (`type`,`id`);--> statement-breakpoint
CREATE INDEX `memories_signals_order_idx` ON `memories` (`signals_count`,`id`);--> statement-breakpoint
CREATE INDEX `memories_active_updated_idx` ON `memories` (`status`,`is_latest`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `memories_active_created_idx` ON `memories` (`status`,`is_latest`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `memories_content_length_idx` ON `memories` (length("content"));--> statement-breakpoint
CREATE INDEX `memories_profile_order_idx` ON `memories` (`type`,"importance" desc,"updated_at" desc,`id`,`status`,`is_latest`);--> statement-breakpoint
CREATE INDEX `memories_active_type_idx` ON `memories` (`status`,`is_latest`,`type`,`id`);--> statement-breakpoint
CREATE INDEX `memories_active_signals_idx` ON `memories` (`status`,`is_latest`,`signals_count`,`id`);--> statement-breakpoint
CREATE TABLE `memory_entities` (
	`memory_id` text NOT NULL,
	`entity_id` text NOT NULL,
	PRIMARY KEY(`memory_id`, `entity_id`)
);
--> statement-breakpoint
CREATE INDEX `memory_entities_entity_idx` ON `memory_entities` (`entity_id`);--> statement-breakpoint
CREATE TABLE `memory_lenses` (
	`id` text PRIMARY KEY NOT NULL,
	`rules_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `memory_plugins` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`runtime` text NOT NULL,
	`endpoint_url` text,
	`worker_script` text,
	`hooks_json` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`signing_secret` text NOT NULL,
	`timeout_ms` integer DEFAULT 2000 NOT NULL,
	`last_invoked_at` text,
	`last_status` text,
	`last_error` text,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `memory_plugins_created_at_idx` ON `memory_plugins` (`created_at`);--> statement-breakpoint
CREATE TABLE `memory_search_index_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`status` text NOT NULL,
	`last_rowid` integer NOT NULL,
	CONSTRAINT "memory_search_index_state_single_row" CHECK(id = 1)
);
--> statement-breakpoint
CREATE TABLE `memory_share_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`share_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`memory_id` text NOT NULL,
	`event` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `memory_shares` (
	`share_id` text PRIMARY KEY NOT NULL,
	`memory_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`owner_membership_id` text NOT NULL,
	`generation` integer NOT NULL,
	`request_id` text NOT NULL,
	`created_at` text NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_shares_request_id_unique` ON `memory_shares` (`request_id`);--> statement-breakpoint
CREATE INDEX `memory_shares_memory_idx` ON `memory_shares` (`memory_id`);--> statement-breakpoint
CREATE TABLE `memory_tags` (
	`memory_id` text NOT NULL,
	`tag` text NOT NULL,
	PRIMARY KEY(`memory_id`, `tag`)
);
--> statement-breakpoint
CREATE INDEX `memory_tags_tag_idx` ON `memory_tags` (`tag`);--> statement-breakpoint
CREATE TABLE `rate_limit_buckets` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`reset_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `rate_limit_buckets_reset_idx` ON `rate_limit_buckets` (`reset_at`);--> statement-breakpoint
CREATE TABLE `tenant_lifecycle` (
	`id` integer PRIMARY KEY NOT NULL,
	`retired` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "tenant_lifecycle_single_row" CHECK(id = 1)
);
