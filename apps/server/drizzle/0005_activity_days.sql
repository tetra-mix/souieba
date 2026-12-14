CREATE TABLE `activity_days` (
	`account_id` text NOT NULL,
	`day` text NOT NULL,
	PRIMARY KEY(`account_id`, `day`)
);
--> statement-breakpoint
CREATE INDEX `activity_days_day` ON `activity_days` (`day`);