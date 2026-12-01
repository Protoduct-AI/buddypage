CREATE TABLE `questions` (
	`id` text PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`actor_via` text NOT NULL,
	`actor_user_id` text,
	`actor_credential_id` text,
	`requested_by` text,
	`prompt` text NOT NULL,
	`options` text NOT NULL,
	`allow_other` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`answer_index` integer,
	`answer_text` text,
	`answered_by` text,
	`answered_at` integer,
	`expires_at` integer NOT NULL,
	`idem_hash` text,
	`request_hash` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`answered_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "questions_status_chk" CHECK("questions"."status" IN ('pending', 'answered', 'declined', 'expired')),
	CONSTRAINT "questions_agent_chk" CHECK("questions"."actor_via" IN ('api_key', 'oauth')),
	CONSTRAINT "questions_prompt_chk" CHECK(length("questions"."prompt") BETWEEN 1 AND 1000),
	CONSTRAINT "questions_options_chk" CHECK(json_valid("questions"."options") AND json_type("questions"."options") = 'array' AND json_array_length("questions"."options") BETWEEN 2 AND 6),
	CONSTRAINT "questions_answer_text_chk" CHECK("questions"."answer_text" IS NULL OR length("questions"."answer_text") BETWEEN 1 AND 1000),
	CONSTRAINT "questions_answer_chk" CHECK(CASE "questions"."status"
        WHEN 'answered' THEN ("questions"."answer_index" IS NULL) <> ("questions"."answer_text" IS NULL)
        ELSE "questions"."answer_index" IS NULL AND "questions"."answer_text" IS NULL END),
	CONSTRAINT "questions_answered_by_chk" CHECK(("questions"."status" IN ('answered', 'declined')) = ("questions"."answered_by" IS NOT NULL) AND ("questions"."answered_by" IS NULL) = ("questions"."answered_at" IS NULL)),
	CONSTRAINT "questions_idem_chk" CHECK(("questions"."idem_hash" IS NULL) = ("questions"."request_hash" IS NULL) AND ("questions"."idem_hash" IS NULL OR (length("questions"."idem_hash") = 64 AND "questions"."idem_hash" NOT GLOB '*[^0-9a-f]*' AND length("questions"."request_hash") = 64 AND "questions"."request_hash" NOT GLOB '*[^0-9a-f]*'))),
	CONSTRAINT "questions_actor_via_chk" CHECK("questions"."actor_via" IN ('session', 'api_key', 'oauth', 'system')),
	CONSTRAINT "questions_actor_user_chk" CHECK(("questions"."actor_via" = 'system') = ("questions"."actor_user_id" IS NULL)),
	CONSTRAINT "questions_actor_credential_chk" CHECK(("questions"."actor_via" IN ('api_key', 'oauth')) = ("questions"."actor_credential_id" IS NOT NULL)),
	CONSTRAINT "questions_requested_by_chk" CHECK("questions"."requested_by" IS NULL OR "questions"."actor_via" IN ('api_key', 'oauth'))
);
--> statement-breakpoint
CREATE INDEX `questions_artifact_status` ON `questions` (`artifact_id`,`status`);--> statement-breakpoint
CREATE INDEX `questions_credential_status` ON `questions` (`actor_credential_id`,`status`);--> statement-breakpoint
CREATE INDEX `questions_actor_created` ON `questions` (`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `questions_status_expires` ON `questions` (`status`,`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `questions_idem_unq` ON `questions` (`idem_hash`);