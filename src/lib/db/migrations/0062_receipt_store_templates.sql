CREATE TABLE `receipt_store_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`store_key` text NOT NULL,
	`strategy` text NOT NULL,
	`column_left` real,
	`column_right` real,
	`uses` integer DEFAULT 1 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `receipt_store_templates_user_store_unique` ON `receipt_store_templates` (`user_id`,`store_key`);