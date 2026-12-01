ALTER TABLE `artifacts` ADD `last_edited_at` integer;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `last_editor_via` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `last_editor_user_id` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `artifacts` ADD `last_editor_credential_id` text;--> statement-breakpoint
ALTER TABLE `artifacts` ADD `last_editor_requested_by` text REFERENCES users(id);