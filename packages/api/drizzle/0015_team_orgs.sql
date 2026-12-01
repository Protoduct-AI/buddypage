ALTER TABLE `orgs` ADD `created_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `orgs` ADD `deleted_at` integer;