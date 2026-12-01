ALTER TABLE `notifications` ADD `approval_id` text REFERENCES approvals(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `notifications` ADD `question_id` text REFERENCES questions(id) ON DELETE cascade;--> statement-breakpoint
CREATE INDEX `notifications_created` ON `notifications` (`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_recipient_approval_unq` ON `notifications` (`recipient_id`,`approval_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_recipient_question_unq` ON `notifications` (`recipient_id`,`question_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_unread_reply_unq` ON `notifications` (`recipient_id`,`thread_id`) WHERE "type" = 'agent.replied' AND "read_at" IS NULL;