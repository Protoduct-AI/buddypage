CREATE TABLE `account_deletions` (
	`user_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`requested_at` integer NOT NULL,
	`purge_after` integer NOT NULL,
	`delete_org_ids` text NOT NULL,
	`claim_id` text,
	`claimed_until` integer,
	`external_deleted_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "account_deletions_state_chk" CHECK("account_deletions"."state" IN ('pending', 'purging', 'done')),
	CONSTRAINT "account_deletions_purge_after_chk" CHECK("account_deletions"."purge_after" > "account_deletions"."requested_at"),
	CONSTRAINT "account_deletions_orgs_chk" CHECK(json_valid("account_deletions"."delete_org_ids") AND json_type("account_deletions"."delete_org_ids") = 'array'),
	CONSTRAINT "account_deletions_claim_chk" CHECK(("account_deletions"."state" = 'purging') OR ("account_deletions"."claim_id" IS NULL)),
	CONSTRAINT "account_deletions_done_chk" CHECK(("account_deletions"."state" = 'done') = ("account_deletions"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `account_deletions_due` ON `account_deletions` (`state`,`purge_after`);--> statement-breakpoint
ALTER TABLE `users` ADD `deleted_at` integer;