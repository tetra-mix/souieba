DROP TABLE `email_challenges`;--> statement-breakpoint
DROP INDEX `accounts_email_unique`;--> statement-breakpoint
ALTER TABLE `accounts` DROP COLUMN `email`;--> statement-breakpoint
ALTER TABLE `auth_flows` DROP COLUMN `email`;