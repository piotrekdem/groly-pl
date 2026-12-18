CREATE TABLE `shopping_product_names` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`product_id` text NOT NULL,
	`locale` text NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`source` text NOT NULL,
	`dictionary_version` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `shopping_products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shopping_product_names_product_locale_unique` ON `shopping_product_names` (`product_id`,`locale`);--> statement-breakpoint
CREATE INDEX `shopping_product_names_user_normalized_idx` ON `shopping_product_names` (`user_id`,`normalized_name`);--> statement-breakpoint
CREATE INDEX `shopping_product_names_user_product_idx` ON `shopping_product_names` (`user_id`,`product_id`);--> statement-breakpoint
ALTER TABLE `shopping_products` ADD `name_locale` text;