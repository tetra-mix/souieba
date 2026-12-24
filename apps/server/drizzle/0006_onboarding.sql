CREATE TABLE `host_persistence` (
	`connection_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`status` text NOT NULL,
	`method` text,
	`instruction_version` integer,
	`policy_revision` integer,
	`noticed_for` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `onboarding_operations` (
	`session_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`resulting_revision` integer NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`session_id`, `idempotency_key`)
);
--> statement-breakpoint
CREATE TABLE `onboarding_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`flow` text NOT NULL,
	`step` text NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`result` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `onboarding_owner` ON `onboarding_sessions` (`person_id`,`connection_id`,`status`);--> statement-breakpoint
ALTER TABLE `persons` ADD `policy_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `share_settings` ADD `policy_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `shared_contexts` ADD `domain` text;--> statement-breakpoint
ALTER TABLE `shared_contexts` ADD `public_result` integer DEFAULT false NOT NULL;