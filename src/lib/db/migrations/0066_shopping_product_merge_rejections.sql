CREATE TABLE `shopping_product_merge_rejections` (
	`user_id` text NOT NULL,
	`product_a` text NOT NULL,
	`product_b` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `product_a`, `product_b`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_a`) REFERENCES `shopping_products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_b`) REFERENCES `shopping_products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shopping_product_merge_rejections_b_idx` ON `shopping_product_merge_rejections` (`product_b`);