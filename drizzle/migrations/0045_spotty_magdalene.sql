CREATE TABLE `optout_registry` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` text NOT NULL,
	`phone` text,
	`bsuid` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `optout_registry_org_phone_unique` ON `optout_registry` (`org_id`,`phone`);--> statement-breakpoint
CREATE UNIQUE INDEX `optout_registry_org_bsuid_unique` ON `optout_registry` (`org_id`,`bsuid`);--> statement-breakpoint
ALTER TABLE `campaigns` ADD `status_reason` text;
--> statement-breakpoint
INSERT OR IGNORE INTO `optout_registry` (`org_id`, `phone`, `bsuid`, `created_at`) SELECT `org_id`, `phone`, `bsuid`, coalesce(`opt_out_at`, unixepoch()) FROM `contacts` WHERE `opt_out_at` IS NOT NULL AND (`phone` IS NOT NULL OR `bsuid` IS NOT NULL);
