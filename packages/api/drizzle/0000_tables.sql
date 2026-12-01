CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`hash` text NOT NULL,
	`scopes` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "api_keys_hash_chk" CHECK(length("api_keys"."hash") = 64 AND "api_keys"."hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "api_keys_scopes_chk" CHECK(json_valid("api_keys"."scopes") AND json_type("api_keys"."scopes") = 'array'),
	CONSTRAINT "api_keys_expires_chk" CHECK("api_keys"."expires_at" > "api_keys"."created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_hash_unq` ON `api_keys` (`hash`);--> statement-breakpoint
CREATE INDEX `api_keys_user_created` ON `api_keys` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`action` text NOT NULL,
	`change` text NOT NULL,
	`change_hash` text NOT NULL,
	`base_meta_rev` integer,
	`base_block_revs` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "approvals_status_chk" CHECK("approvals"."status" IN ('pending', 'approved', 'rejected', 'expired', 'invalid')),
	CONSTRAINT "approvals_change_chk" CHECK(json_valid("approvals"."change")),
	CONSTRAINT "approvals_change_hash_chk" CHECK(length("approvals"."change_hash") = 64 AND "approvals"."change_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "approvals_base_block_revs_chk" CHECK("approvals"."base_block_revs" IS NULL OR json_valid("approvals"."base_block_revs")),
	CONSTRAINT "approvals_decided_chk" CHECK(("approvals"."status" IN ('approved', 'rejected')) = ("approvals"."decided_by" IS NOT NULL) AND ("approvals"."decided_by" IS NULL) = ("approvals"."decided_at" IS NULL)),
	CONSTRAINT "approvals_consumed_chk" CHECK("approvals"."consumed_at" IS NULL OR "approvals"."status" = 'approved'),
	CONSTRAINT "approvals_actor_via_chk" CHECK("approvals"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "approvals_actor_user_chk" CHECK(("approvals"."actor_via" = 'system') = ("approvals"."actor_user_id" IS NULL)),
	CONSTRAINT "approvals_actor_credential_chk" CHECK(("approvals"."actor_via" IN ('api_key', 'oauth')) = ("approvals"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "approvals_requested_by_chk" CHECK("approvals"."requested_by" IS NULL OR "approvals"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `approvals_artifact_status` ON `approvals` (`artifact_id`,`status`);--> statement-breakpoint
CREATE INDEX `approvals_status_expires` ON `approvals` (`status`,`expires_at`);--> statement-breakpoint
CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`folder_id` text,
	`meta_rev` integer DEFAULT 0 NOT NULL,
	`current_version` integer DEFAULT 0 NOT NULL,
	`copied_from_artifact_id` text,
	`copied_from_version` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_by` text,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`copied_from_artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "artifacts_kind_chk" CHECK("artifacts"."kind" IN ('doc', 'board', 'page')),
	CONSTRAINT "artifacts_meta_rev_chk" CHECK("artifacts"."meta_rev" >= 0),
	CONSTRAINT "artifacts_current_version_chk" CHECK("artifacts"."current_version" >= 0)
);
--> statement-breakpoint
CREATE INDEX `artifacts_org_updated` ON `artifacts` (`org_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `artifacts_owner_updated` ON `artifacts` (`owner_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `artifacts_folder` ON `artifacts` (`folder_id`);--> statement-breakpoint
CREATE INDEX `artifacts_deleted` ON `artifacts` (`deleted_at`) WHERE "artifacts"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `artifacts_copied_from` ON `artifacts` (`copied_from_artifact_id`);--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`version_no` integer,
	`content_hash` text NOT NULL,
	`media_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`file_name` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`,`version_no`) REFERENCES `versions`(`artifact_id`,`version_no`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "attachments_content_hash_chk" CHECK(length("attachments"."content_hash") = 64 AND "attachments"."content_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "attachments_size_chk" CHECK("attachments"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachments_version_hash_unq` ON `attachments` (`artifact_id`,`version_no`,`content_hash`) WHERE "attachments"."version_no" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `attachments_draft_hash_unq` ON `attachments` (`artifact_id`,`content_hash`) WHERE "attachments"."version_no" IS NULL;--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`artifact_id` text,
	`detail` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "audit_log_action_chk" CHECK(length("audit_log"."action") BETWEEN 1 AND 64),
	CONSTRAINT "audit_log_detail_chk" CHECK("audit_log"."detail" IS NULL OR json_valid("audit_log"."detail")),
	CONSTRAINT "audit_log_actor_via_chk" CHECK("audit_log"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "audit_log_actor_user_chk" CHECK(("audit_log"."actor_via" = 'system') = ("audit_log"."actor_user_id" IS NULL)),
	CONSTRAINT "audit_log_actor_credential_chk" CHECK(("audit_log"."actor_via" IN ('api_key', 'oauth')) = ("audit_log"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "audit_log_requested_by_chk" CHECK("audit_log"."requested_by" IS NULL OR "audit_log"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `audit_log_org_created` ON `audit_log` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_log_artifact_created` ON `audit_log` (`artifact_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_log_actor_created` ON `audit_log` (`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `comment_reactions` (
	`comment_id` text NOT NULL,
	`user_id` text NOT NULL,
	`emoji` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`comment_id`, `user_id`, `emoji`),
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `comment_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`anchor` text,
	`tab_id` text,
	`block_id` text,
	`quote` text,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_by` text,
	`resolved_at` integer,
	`sent_to_agent_at` integer,
	`sent_to_agent_by` text,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sent_to_agent_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "comment_threads_status_chk" CHECK("comment_threads"."status" IN ('open', 'resolved')),
	CONSTRAINT "comment_threads_anchor_chk" CHECK("comment_threads"."anchor" IS NULL OR json_valid("comment_threads"."anchor")),
	CONSTRAINT "comment_threads_resolved_chk" CHECK(("comment_threads"."status" = 'resolved') = ("comment_threads"."resolved_at" IS NOT NULL)),
	CONSTRAINT "comment_threads_actor_not_system_chk" CHECK("comment_threads"."actor_via" <> 'system'),
	CONSTRAINT "comment_threads_actor_via_chk" CHECK("comment_threads"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "comment_threads_actor_user_chk" CHECK(("comment_threads"."actor_via" = 'system') = ("comment_threads"."actor_user_id" IS NULL)),
	CONSTRAINT "comment_threads_actor_credential_chk" CHECK(("comment_threads"."actor_via" IN ('api_key', 'oauth')) = ("comment_threads"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "comment_threads_requested_by_chk" CHECK("comment_threads"."requested_by" IS NULL OR "comment_threads"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `comment_threads_artifact_status` ON `comment_threads` (`artifact_id`,`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `comments` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	`edited_at` integer,
	`deleted_at` integer,
	FOREIGN KEY (`thread_id`) REFERENCES `comment_threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "comments_actor_not_system_chk" CHECK("comments"."actor_via" <> 'system'),
	CONSTRAINT "comments_actor_via_chk" CHECK("comments"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "comments_actor_user_chk" CHECK(("comments"."actor_via" = 'system') = ("comments"."actor_user_id" IS NULL)),
	CONSTRAINT "comments_actor_credential_chk" CHECK(("comments"."actor_via" IN ('api_key', 'oauth')) = ("comments"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "comments_requested_by_chk" CHECK("comments"."requested_by" IS NULL OR "comments"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `comments_thread_created` ON `comments` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `comments_actor_created` ON `comments` (`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `events` (
	`artifact_id` text NOT NULL,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`payload` text NOT NULL,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`artifact_id`, `seq`),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "events_seq_chk" CHECK("events"."seq" >= 1),
	CONSTRAINT "events_type_chk" CHECK(length("events"."type") BETWEEN 1 AND 64),
	CONSTRAINT "events_payload_chk" CHECK(json_valid("events"."payload")),
	CONSTRAINT "events_actor_via_chk" CHECK("events"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "events_actor_user_chk" CHECK(("events"."actor_via" = 'system') = ("events"."actor_user_id" IS NULL)),
	CONSTRAINT "events_actor_credential_chk" CHECK(("events"."actor_via" IN ('api_key', 'oauth')) = ("events"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "events_requested_by_chk" CHECK("events"."requested_by" IS NULL OR "events"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `events_created` ON `events` (`created_at`);--> statement-breakpoint
CREATE TABLE `folders` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "folders_not_own_parent_chk" CHECK("folders"."parent_id" IS NULL OR "folders"."parent_id" <> "folders"."id")
);
--> statement-breakpoint
CREATE INDEX `folders_org_parent` ON `folders` (`org_id`,`parent_id`);--> statement-breakpoint
CREATE TABLE `idempotency_keys` (
	`user_id` text NOT NULL,
	`operation` text NOT NULL,
	`key` text NOT NULL,
	`request_hash` text,
	`response_status` integer,
	`response_body` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `operation`, `key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "idempotency_keys_key_chk" CHECK(length("idempotency_keys"."key") BETWEEN 1 AND 255),
	CONSTRAINT "idempotency_keys_request_hash_chk" CHECK("idempotency_keys"."request_hash" IS NULL OR (length("idempotency_keys"."request_hash") = 64 AND "idempotency_keys"."request_hash" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "idempotency_keys_response_chk" CHECK("idempotency_keys"."response_body" IS NULL OR json_valid("idempotency_keys"."response_body"))
);
--> statement-breakpoint
CREATE INDEX `idempotency_keys_expires` ON `idempotency_keys` (`expires_at`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_id` text NOT NULL,
	`type` text NOT NULL,
	`actor_user_id` text,
	`artifact_id` text,
	`thread_id` text,
	`comment_id` text,
	`snippet` text,
	`read_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`recipient_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thread_id`) REFERENCES `comment_threads`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `notifications_recipient_read_created` ON `notifications` (`recipient_id`,`read_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_recipient_created` ON `notifications` (`recipient_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_artifact` ON `notifications` (`artifact_id`);--> statement-breakpoint
CREATE INDEX `notifications_thread` ON `notifications` (`thread_id`);--> statement-breakpoint
CREATE INDEX `notifications_comment` ON `notifications` (`comment_id`);--> statement-breakpoint
CREATE TABLE `oauth_access_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `oauth_grants`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "oauth_access_tokens_hash_chk" CHECK(length("oauth_access_tokens"."token_hash") = 64 AND "oauth_access_tokens"."token_hash" NOT GLOB '*[^0-9a-f]*')
);
--> statement-breakpoint
CREATE INDEX `oauth_access_tokens_grant` ON `oauth_access_tokens` (`grant_id`);--> statement-breakpoint
CREATE INDEX `oauth_access_tokens_expires` ON `oauth_access_tokens` (`expires_at`);--> statement-breakpoint
CREATE TABLE `oauth_auth_codes` (
	`code_hash` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `oauth_grants`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "oauth_auth_codes_hash_chk" CHECK(length("oauth_auth_codes"."code_hash") = 64 AND "oauth_auth_codes"."code_hash" NOT GLOB '*[^0-9a-f]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_auth_codes_grant_unq` ON `oauth_auth_codes` (`grant_id`);--> statement-breakpoint
CREATE INDEX `oauth_auth_codes_expires` ON `oauth_auth_codes` (`expires_at`);--> statement-breakpoint
CREATE TABLE `oauth_consents` (
	`handle_hash` text PRIMARY KEY NOT NULL,
	`browser_cookie` text NOT NULL,
	`browser_value_hash` text NOT NULL,
	`user_id` text NOT NULL,
	`login_provider` text NOT NULL,
	`org_id` text,
	`client_id` text NOT NULL,
	`shown_scopes` text NOT NULL,
	`authorize_url` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "oauth_consents_handle_chk" CHECK(length("oauth_consents"."handle_hash") = 64 AND "oauth_consents"."handle_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "oauth_consents_browser_value_chk" CHECK(length("oauth_consents"."browser_value_hash") = 64 AND "oauth_consents"."browser_value_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "oauth_consents_login_provider_chk" CHECK("oauth_consents"."login_provider" IN ('access', 'clerk')),
	CONSTRAINT "oauth_consents_scopes_chk" CHECK(json_valid("oauth_consents"."shown_scopes") AND json_type("oauth_consents"."shown_scopes") = 'array')
);
--> statement-breakpoint
CREATE INDEX `oauth_consents_expires` ON `oauth_consents` (`expires_at`);--> statement-breakpoint
CREATE TABLE `oauth_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`org_id` text,
	`client_id` text NOT NULL,
	`client_name` text,
	`scopes` text NOT NULL,
	`resource` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	`revoke_reason` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "oauth_grants_scopes_chk" CHECK(json_valid("oauth_grants"."scopes") AND json_type("oauth_grants"."scopes") = 'array'),
	CONSTRAINT "oauth_grants_revoked_chk" CHECK("oauth_grants"."revoke_reason" IS NULL OR "oauth_grants"."revoked_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `oauth_grants_user_client` ON `oauth_grants` (`user_id`,`client_id`);--> statement-breakpoint
CREATE INDEX `oauth_grants_expires` ON `oauth_grants` (`expires_at`);--> statement-breakpoint
CREATE TABLE `oauth_refresh_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`generation` integer NOT NULL,
	`state` text NOT NULL,
	`reservation_id` text,
	`claimed_at` integer,
	`used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `oauth_grants`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "oauth_refresh_tokens_hash_chk" CHECK(length("oauth_refresh_tokens"."token_hash") = 64 AND "oauth_refresh_tokens"."token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "oauth_refresh_tokens_generation_chk" CHECK("oauth_refresh_tokens"."generation" >= 1),
	CONSTRAINT "oauth_refresh_tokens_state_chk" CHECK("oauth_refresh_tokens"."state" IN ('current', 'pending', 'rotating', 'used'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_refresh_tokens_generation_unq` ON `oauth_refresh_tokens` (`grant_id`,`generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_refresh_tokens_current_unq` ON `oauth_refresh_tokens` (`grant_id`) WHERE "oauth_refresh_tokens"."state" = 'current';--> statement-breakpoint
CREATE TABLE `org_members` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer NOT NULL,
	`removed_at` integer,
	PRIMARY KEY(`org_id`, `user_id`),
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "org_members_role_chk" CHECK("org_members"."role" IN ('member', 'admin', 'owner', 'guest'))
);
--> statement-breakpoint
CREATE INDEX `org_members_user` ON `org_members` (`user_id`);--> statement-breakpoint
CREATE TABLE `orgs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`personal_owner_id` text,
	`external_sharing_enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`personal_owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "orgs_kind_chk" CHECK("orgs"."kind" IN ('instance', 'personal', 'team')),
	CONSTRAINT "orgs_personal_owner_chk" CHECK(("orgs"."kind" = 'personal') = ("orgs"."personal_owner_id" IS NOT NULL)),
	CONSTRAINT "orgs_external_sharing_chk" CHECK("orgs"."external_sharing_enabled" IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orgs_instance_unq` ON `orgs` (`kind`) WHERE "orgs"."kind" = 'instance';--> statement-breakpoint
CREATE UNIQUE INDEX `orgs_personal_owner_unq` ON `orgs` (`personal_owner_id`) WHERE "orgs"."personal_owner_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `pins` (
	`user_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `artifact_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pins_artifact` ON `pins` (`artifact_id`);--> statement-breakpoint
CREATE TABLE `room_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "room_outbox_kind_chk" CHECK(length("room_outbox"."kind") BETWEEN 1 AND 64),
	CONSTRAINT "room_outbox_attempts_chk" CHECK("room_outbox"."attempts" >= 0),
	CONSTRAINT "room_outbox_payload_chk" CHECK("room_outbox"."payload" IS NULL OR json_valid("room_outbox"."payload"))
);
--> statement-breakpoint
CREATE INDEX `room_outbox_next_attempt` ON `room_outbox` (`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `room_outbox_artifact` ON `room_outbox` (`artifact_id`);--> statement-breakpoint
CREATE TABLE `shares` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`subject_type` text NOT NULL,
	`subject_id` text,
	`role` text NOT NULL,
	`pinned_version` integer,
	`expires_at` integer,
	`revoked_at` integer,
	`revoked_by` text,
	`link_token_hash` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`revoked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`,`pinned_version`) REFERENCES `versions`(`artifact_id`,`version_no`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "shares_subject_type_chk" CHECK("shares"."subject_type" IN ('user', 'org', 'link', 'group', 'email')),
	CONSTRAINT "shares_role_chk" CHECK("shares"."role" IN ('viewer', 'commenter', 'editor')),
	CONSTRAINT "shares_subject_id_chk" CHECK(("shares"."subject_type" = 'link') = ("shares"."subject_id" IS NULL)),
	CONSTRAINT "shares_link_token_chk" CHECK(("shares"."subject_type" = 'link') = ("shares"."link_token_hash" IS NOT NULL)),
	CONSTRAINT "shares_link_token_hash_chk" CHECK("shares"."link_token_hash" IS NULL OR (length("shares"."link_token_hash") = 64 AND "shares"."link_token_hash" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "shares_link_role_chk" CHECK("shares"."subject_type" <> 'link' OR "shares"."role" = 'viewer'),
	CONSTRAINT "shares_pinned_version_chk" CHECK("shares"."pinned_version" IS NULL OR "shares"."pinned_version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shares_link_token_unq` ON `shares` (`link_token_hash`) WHERE "shares"."link_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `shares_live_subject_unq` ON `shares` (`artifact_id`,`subject_type`,`subject_id`) WHERE "shares"."revoked_at" IS NULL AND "shares"."subject_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `shares_artifact` ON `shares` (`artifact_id`);--> statement-breakpoint
CREATE INDEX `shares_subject` ON `shares` (`subject_type`,`subject_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`login_provider` text NOT NULL,
	`external_id` text NOT NULL,
	`email` text,
	`name` text,
	`avatar_url` text,
	`is_active` integer DEFAULT true NOT NULL,
	`deactivated_at` integer,
	`preferences` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "users_login_provider_chk" CHECK("users"."login_provider" IN ('access', 'clerk')),
	CONSTRAINT "users_external_id_chk" CHECK(length("users"."external_id") > 0),
	CONSTRAINT "users_is_active_chk" CHECK("users"."is_active" IN (0, 1)),
	CONSTRAINT "users_preferences_chk" CHECK("users"."preferences" IS NULL OR (json_valid("users"."preferences") AND json_type("users"."preferences") = 'object'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_identity_unq` ON `users` (`login_provider`,`external_id`);--> statement-breakpoint
CREATE INDEX `users_email` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `versions` (
	`artifact_id` text NOT NULL,
	`version_no` integer NOT NULL,
	`rev` integer NOT NULL,
	`content_format` text NOT NULL,
	`storage_key` text NOT NULL,
	`content_hash` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`trigger` text NOT NULL,
	`restored_from` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`artifact_id`, `version_no`),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`,`restored_from`) REFERENCES `versions`(`artifact_id`,`version_no`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "versions_version_no_chk" CHECK("versions"."version_no" >= 1),
	CONSTRAINT "versions_rev_chk" CHECK("versions"."rev" >= 0),
	CONSTRAINT "versions_size_chk" CHECK("versions"."size_bytes" >= 0),
	CONSTRAINT "versions_content_hash_chk" CHECK(length("versions"."content_hash") = 64 AND "versions"."content_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "versions_trigger_chk" CHECK("versions"."trigger" IN ('auto', 'manual', 'share', 'agent_done', 'restore')),
	CONSTRAINT "versions_restored_from_chk" CHECK(("versions"."trigger" = 'restore') = ("versions"."restored_from" IS NOT NULL) AND ("versions"."restored_from" IS NULL OR "versions"."restored_from" < "versions"."version_no")),
	CONSTRAINT "versions_actor_via_chk" CHECK("versions"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "versions_actor_user_chk" CHECK(("versions"."actor_via" = 'system') = ("versions"."actor_user_id" IS NULL)),
	CONSTRAINT "versions_actor_credential_chk" CHECK(("versions"."actor_via" IN ('api_key', 'oauth')) = ("versions"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "versions_requested_by_chk" CHECK("versions"."requested_by" IS NULL OR "versions"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `versions_content_hash` ON `versions` (`content_hash`);