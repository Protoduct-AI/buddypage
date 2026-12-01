ALTER TABLE `orgs` ADD `public_links_enabled` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `orgs` ADD `pages_enabled` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `orgs` ADD `agents_enabled` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `orgs` ADD `invite_policy` text DEFAULT 'admins' NOT NULL;--> statement-breakpoint
ALTER TABLE `orgs` ADD `invite_domains` text;--> statement-breakpoint
ALTER TABLE `orgs` ADD `report_contact` text;