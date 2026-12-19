CREATE TABLE `recipe_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`locale` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recipe_sources_user_url_locale_unique` ON `recipe_sources` (`user_id`,`url`,`locale`);--> statement-breakpoint
CREATE INDEX `recipe_sources_user_idx` ON `recipe_sources` (`user_id`,`created_at`);