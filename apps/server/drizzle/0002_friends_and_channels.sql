ALTER TABLE `invites` ADD `invitee_id` text;--> statement-breakpoint
ALTER TABLE `persons` ADD `handle` text;--> statement-breakpoint
ALTER TABLE `persons` ADD `discoverable` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `persons` ADD `friend_requests` text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
-- 既存の人に仮のユーザー名を付ける（user + 16進8桁）。本人があとで変えられる
UPDATE `persons` SET `handle` = 'user' || lower(hex(randomblob(4))) WHERE `handle` IS NULL AND `deleted_at` IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `persons_handle_unique` ON `persons` (`handle`);