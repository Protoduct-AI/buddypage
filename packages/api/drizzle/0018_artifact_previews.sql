CREATE TABLE `artifact_previews` (
	`artifact_id` text PRIMARY KEY NOT NULL,
	`rev` integer NOT NULL,
	`v` integer NOT NULL,
	`json` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
