CREATE TABLE `shopping_products` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`brand` text,
	`barcode` text,
	`unit` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shopping_products_user_name_idx` ON `shopping_products` (`user_id`,`name`);
--> statement-breakpoint
CREATE INDEX `shopping_products_barcode_idx` ON `shopping_products` (`user_id`,`barcode`);
--> statement-breakpoint
CREATE TABLE `shopping_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`store_name` text,
	`purchased_at` integer NOT NULL,
	`total` real,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`status` text DEFAULT 'confirmed' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shopping_receipts_user_date_idx` ON `shopping_receipts` (`user_id`,`purchased_at`);
--> statement-breakpoint
CREATE TABLE `shopping_price_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`product_id` text NOT NULL,
	`receipt_id` text,
	`store_name` text,
	`price` real NOT NULL,
	`quantity` real DEFAULT 1 NOT NULL,
	`unit` text,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`purchased_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `shopping_products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`receipt_id`) REFERENCES `shopping_receipts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `shopping_prices_user_product_date_idx` ON `shopping_price_observations` (`user_id`,`product_id`,`purchased_at`);
--> statement-breakpoint
CREATE INDEX `shopping_prices_receipt_idx` ON `shopping_price_observations` (`receipt_id`);
