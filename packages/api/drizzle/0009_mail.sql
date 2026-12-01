CREATE TABLE `mail_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_key` text NOT NULL,
	`scope` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer,
	CONSTRAINT "mail_blocks_reason_chk" CHECK("mail_blocks"."reason" IN ('unsubscribed', 'undeliverable')),
	CONSTRAINT "mail_blocks_key_chk" CHECK(length("mail_blocks"."recipient_key") BETWEEN 3 AND 80),
	CONSTRAINT "mail_blocks_scope_chk" CHECK(length("mail_blocks"."scope") BETWEEN 3 AND 80)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_blocks_key_scope_unq` ON `mail_blocks` (`recipient_key`,`scope`);--> statement-breakpoint
CREATE INDEX `mail_blocks_expires` ON `mail_blocks` (`expires_at`);--> statement-breakpoint
CREATE TABLE `mail_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`purpose` text NOT NULL,
	`template` text NOT NULL,
	`category` text NOT NULL,
	`locale` text NOT NULL,
	`recipient_user_id` text,
	`recipient_email` text,
	`recipient_email_hash` text NOT NULL,
	`actor_user_id` text,
	`artifact_id` text,
	`check_user_id` text NOT NULL,
	`check_action` text NOT NULL,
	`link_path` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`priority` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`claim_id` text,
	`claimed_until` integer,
	`last_error` text,
	`message_id` text,
	`unsubscribe_hash` text,
	`created_at` integer NOT NULL,
	`sent_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recipient_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`check_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mail_outbox_purpose_chk" CHECK("mail_outbox"."purpose" IN ('invite', 'notify')),
	CONSTRAINT "mail_outbox_locale_chk" CHECK("mail_outbox"."locale" IN ('ja', 'en')),
	CONSTRAINT "mail_outbox_status_chk" CHECK("mail_outbox"."status" IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "mail_outbox_priority_chk" CHECK("mail_outbox"."priority" IN (0, 1)),
	CONSTRAINT "mail_outbox_attempts_chk" CHECK("mail_outbox"."attempts" >= 0),
	CONSTRAINT "mail_outbox_template_chk" CHECK(length("mail_outbox"."template") BETWEEN 1 AND 64),
	CONSTRAINT "mail_outbox_category_chk" CHECK(length("mail_outbox"."category") BETWEEN 1 AND 64),
	CONSTRAINT "mail_outbox_check_action_chk" CHECK(length("mail_outbox"."check_action") BETWEEN 1 AND 64),
	CONSTRAINT "mail_outbox_dedupe_chk" CHECK(length("mail_outbox"."dedupe_key") BETWEEN 1 AND 255),
	CONSTRAINT "mail_outbox_link_chk" CHECK(substr("mail_outbox"."link_path", 1, 1) = '/' AND substr("mail_outbox"."link_path", 2, 1) <> '/'),
	CONSTRAINT "mail_outbox_hash_chk" CHECK(length("mail_outbox"."recipient_email_hash") = 64 AND "mail_outbox"."recipient_email_hash" NOT GLOB '*[^0-9a-f]*' AND ("mail_outbox"."unsubscribe_hash" IS NULL OR (length("mail_outbox"."unsubscribe_hash") = 64 AND "mail_outbox"."unsubscribe_hash" NOT GLOB '*[^0-9a-f]*'))),
	CONSTRAINT "mail_outbox_recipient_chk" CHECK("mail_outbox"."recipient_user_id" IS NOT NULL OR "mail_outbox"."recipient_email" IS NOT NULL OR "mail_outbox"."status" IN ('sent', 'failed', 'skipped')),
	CONSTRAINT "mail_outbox_claim_chk" CHECK(("mail_outbox"."status" = 'sending') = ("mail_outbox"."claim_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_outbox_dedupe_unq` ON `mail_outbox` (`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `mail_outbox_unsubscribe_unq` ON `mail_outbox` (`unsubscribe_hash`);--> statement-breakpoint
CREATE INDEX `mail_outbox_due` ON `mail_outbox` (`status`,`priority`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `mail_outbox_actor_created` ON `mail_outbox` (`actor_user_id`,`purpose`,`created_at`);--> statement-breakpoint
CREATE INDEX `mail_outbox_org_created` ON `mail_outbox` (`org_id`,`purpose`,`created_at`);--> statement-breakpoint
CREATE INDEX `mail_outbox_finished` ON `mail_outbox` (`finished_at`);--> statement-breakpoint
CREATE INDEX `mail_outbox_artifact` ON `mail_outbox` (`artifact_id`);--> statement-breakpoint
CREATE TABLE `mail_state` (
	`key` text PRIMARY KEY NOT NULL,
	`paused_reason` text,
	`paused_error` text,
	`paused_at` integer,
	`hold_until` integer,
	`hold_error` text,
	`updated_at` integer NOT NULL,
	CONSTRAINT "mail_state_key_chk" CHECK("mail_state"."key" = 'sending'),
	CONSTRAINT "mail_state_paused_chk" CHECK("mail_state"."paused_reason" IS NULL OR "mail_state"."paused_reason" IN ('account_suspended', 'sender_not_ready')),
	CONSTRAINT "mail_state_paused_at_chk" CHECK(("mail_state"."paused_reason" IS NULL) = ("mail_state"."paused_at" IS NULL))
);
