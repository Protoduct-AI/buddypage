CREATE TABLE `invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`artifact_id` text,
	`target_key` text NOT NULL,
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
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "invitations_kind_chk" CHECK("invitations"."kind" IN ('artifact', 'org')),
	CONSTRAINT "invitations_role_chk" CHECK(("invitations"."kind" = 'artifact' AND "invitations"."role" IN ('viewer', 'commenter', 'editor')) OR ("invitations"."kind" = 'org' AND "invitations"."role" IN ('member', 'admin'))),
	CONSTRAINT "invitations_artifact_chk" CHECK(("invitations"."kind" = 'artifact') = ("invitations"."artifact_id" IS NOT NULL)),
	CONSTRAINT "invitations_target_chk" CHECK(length("invitations"."target_key") BETWEEN 3 AND 80),
	CONSTRAINT "invitations_email_chk" CHECK(length("invitations"."email") BETWEEN 3 AND 254),
	CONSTRAINT "invitations_hash_chk" CHECK(length("invitations"."token_hash") = 64 AND "invitations"."token_hash" NOT GLOB '*[^0-9a-f]*' AND length("invitations"."email_hash") = 64 AND "invitations"."email_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "invitations_expires_chk" CHECK("invitations"."expires_at" > "invitations"."created_at"),
	CONSTRAINT "invitations_accepted_chk" CHECK(("invitations"."accepted_at" IS NULL) = ("invitations"."accepted_by" IS NULL)),
	CONSTRAINT "invitations_revoked_chk" CHECK(("invitations"."revoked_at" IS NULL) = ("invitations"."revoked_by" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invitations_token_unq` ON `invitations` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `invitations_live_unq` ON `invitations` (`target_key`,`email_hash`) WHERE "invitations"."revoked_at" IS NULL AND "invitations"."accepted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `invitations_target` ON `invitations` (`target_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `invitations_org_created` ON `invitations` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `invitations_inviter_created` ON `invitations` (`invited_by`,`created_at`);--> statement-breakpoint
CREATE INDEX `invitations_email` ON `invitations` (`email_hash`);--> statement-breakpoint
CREATE INDEX `invitations_artifact` ON `invitations` (`artifact_id`);