CREATE TABLE `project_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`role` text NOT NULL,
	`email` text NOT NULL,
	`email_hash` text NOT NULL,
	`token_hash` text NOT NULL,
	`invited_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`revoked_by` text,
	`accepted_at` integer,
	`accepted_by` text,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_invitations_role_chk" CHECK("project_invitations"."role" IN ('viewer', 'commenter', 'editor')),
	CONSTRAINT "project_invitations_email_chk" CHECK(length("project_invitations"."email") BETWEEN 3 AND 254),
	CONSTRAINT "project_invitations_hash_chk" CHECK(length("project_invitations"."token_hash") = 64 AND "project_invitations"."token_hash" NOT GLOB '*[^0-9a-f]*' AND length("project_invitations"."email_hash") = 64 AND "project_invitations"."email_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "project_invitations_expires_chk" CHECK("project_invitations"."expires_at" > "project_invitations"."created_at"),
	CONSTRAINT "project_invitations_accepted_chk" CHECK(("project_invitations"."accepted_at" IS NULL) = ("project_invitations"."accepted_by" IS NULL)),
	CONSTRAINT "project_invitations_revoked_chk" CHECK(("project_invitations"."revoked_at" IS NULL) = ("project_invitations"."revoked_by" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_invitations_token_unq` ON `project_invitations` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_invitations_live_unq` ON `project_invitations` (`project_id`,`email_hash`) WHERE "project_invitations"."revoked_at" IS NULL AND "project_invitations"."accepted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `project_invitations_email` ON `project_invitations` (`email_hash`);--> statement-breakpoint
CREATE INDEX `project_invitations_org_created` ON `project_invitations` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `project_invitations_inviter_created` ON `project_invitations` (`invited_by`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_members` (
	`project_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`added_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`removed_at` integer,
	PRIMARY KEY(`project_id`, `user_id`),
	FOREIGN KEY (`project_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_members_role_chk" CHECK("project_members"."role" IN ('viewer', 'commenter', 'editor', 'manager'))
);
--> statement-breakpoint
CREATE INDEX `project_members_user` ON `project_members` (`user_id`,`project_id`);--> statement-breakpoint
CREATE TABLE `project_pins` (
	`project_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`position` integer NOT NULL,
	`pinned_by` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `artifact_id`),
	FOREIGN KEY (`project_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pinned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`folder_id` text PRIMARY KEY NOT NULL,
	`description` text,
	`shared_at` integer,
	`shared_by` text,
	`paused_at` integer,
	`org_role` text,
	`rev` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shared_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "projects_org_role_chk" CHECK("projects"."org_role" IS NULL OR "projects"."org_role" IN ('viewer', 'commenter', 'editor')),
	CONSTRAINT "projects_description_chk" CHECK("projects"."description" IS NULL OR length("projects"."description") <= 500)
);
--> statement-breakpoint
ALTER TABLE `folders` ADD `project_id` text REFERENCES folders(id);--> statement-breakpoint
CREATE INDEX `folders_project` ON `folders` (`project_id`);--> statement-breakpoint
WITH RECURSIVE `project_tree`(`id`, `root`) AS (SELECT `id`, `id` FROM `folders` WHERE `parent_id` IS NULL UNION ALL SELECT `f`.`id`, `t`.`root` FROM `folders` `f` JOIN `project_tree` `t` ON `f`.`parent_id` = `t`.`id`) UPDATE `folders` SET `project_id` = (SELECT `root` FROM `project_tree` WHERE `project_tree`.`id` = `folders`.`id`) WHERE `project_id` IS NULL;
