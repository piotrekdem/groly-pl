CREATE TABLE `shopping_store_item_codes` (
	`user_id` text NOT NULL,
	`store_key` text NOT NULL,
	`code` text NOT NULL,
	`product_id` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `store_key`, `code`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `shopping_products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shopping_store_item_codes_product_idx` ON `shopping_store_item_codes` (`product_id`);