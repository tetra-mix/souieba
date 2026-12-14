CREATE TABLE `activity_days` (
	`account_id` text NOT NULL,
	`day` text NOT NULL,
	PRIMARY KEY(`account_id`, `day`)
);
--> statement-breakpoint
CREATE INDEX `activity_days_day` ON `activity_days` (`day`);--> statement-breakpoint
CREATE TABLE `analysis_records` (
	`id` text PRIMARY KEY NOT NULL,
	`context_id` text,
	`owner_id` text NOT NULL,
	`client_name` text NOT NULL,
	`body` text,
	`classification` text NOT NULL,
	`sensitivity` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	`recipients` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `analysis_records_created` ON `analysis_records` (`created_at`);--> statement-breakpoint
CREATE INDEX `analysis_records_owner` ON `analysis_records` (`owner_id`);--> statement-breakpoint
CREATE INDEX `analysis_records_context` ON `analysis_records` (`context_id`);--> statement-breakpoint
CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`kind` text NOT NULL,
	`body` text NOT NULL,
	`context_id` text,
	`tool_name` text,
	`error_code` text,
	`client_name` text NOT NULL,
	`version` text NOT NULL,
	`status` text NOT NULL,
	`admin_note` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`resolved_at` text
);
--> statement-breakpoint
CREATE INDEX `feedback_status` ON `feedback` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `feedback_person` ON `feedback` (`person_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `persons` ADD `improvement_opt_in` integer DEFAULT true NOT NULL;