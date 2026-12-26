CREATE TABLE `upload_tickets` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`artifact_id` text NOT NULL,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`client_id` text,
	`content_hash` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`file_name` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "upload_tickets_token_hash_chk" CHECK(length("upload_tickets"."token_hash") = 64 AND "upload_tickets"."token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "upload_tickets_content_hash_chk" CHECK(length("upload_tickets"."content_hash") = 64 AND "upload_tickets"."content_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "upload_tickets_size_chk" CHECK("upload_tickets"."size_bytes" > 0),
	CONSTRAINT "upload_tickets_name_chk" CHECK(length("upload_tickets"."file_name") BETWEEN 1 AND 200),
	CONSTRAINT "upload_tickets_agent_chk" CHECK("upload_tickets"."actor_via" IN ('api_key', 'oauth')),
	CONSTRAINT "upload_tickets_client_chk" CHECK(("upload_tickets"."actor_via" = 'oauth') = ("upload_tickets"."client_id" IS NOT NULL)),
	CONSTRAINT "upload_tickets_actor_via_chk" CHECK("upload_tickets"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "upload_tickets_actor_user_chk" CHECK(("upload_tickets"."actor_via" = 'system') = ("upload_tickets"."actor_user_id" IS NULL)),
	CONSTRAINT "upload_tickets_actor_credential_chk" CHECK(("upload_tickets"."actor_via" IN ('api_key', 'oauth')) = ("upload_tickets"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "upload_tickets_requested_by_chk" CHECK("upload_tickets"."requested_by" IS NULL OR "upload_tickets"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_tickets_token_unq` ON `upload_tickets` (`token_hash`);--> statement-breakpoint
CREATE INDEX `upload_tickets_expires` ON `upload_tickets` (`expires_at`);--> statement-breakpoint
CREATE INDEX `upload_tickets_artifact` ON `upload_tickets` (`artifact_id`);