CREATE TABLE `recent_opens` (
	`user_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`opened_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `artifact_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recent_opens_user_opened` ON `recent_opens` (`user_id`,`opened_at`);--> statement-breakpoint
CREATE INDEX `recent_opens_artifact` ON `recent_opens` (`artifact_id`);