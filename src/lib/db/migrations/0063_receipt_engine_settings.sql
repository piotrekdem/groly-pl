CREATE TABLE `receipt_engine_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`action` text NOT NULL,
	`detail` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `receipt_engine_audit_created_idx` ON `receipt_engine_audit` (`created_at`);--> statement-breakpoint
CREATE TABLE `receipt_engine_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`engine` text DEFAULT 'tesseract' NOT NULL,
	`mode` text DEFAULT 'when_needed' NOT NULL,
	`consent_at` integer,
	`azure_endpoint` text,
	`azure_key` text,
	`azure_key_set_at` integer,
	`openai_preset` text,
	`openai_base_url` text,
	`openai_model` text,
	`openai_key` text,
	`openai_key_set_at` integer,
	`allow_loopback` integer DEFAULT false NOT NULL,
	`monthly_limit` integer,
	`user_daily_limit` integer,
	`local_process_mode` text DEFAULT 'on_demand' NOT NULL,
	`local_model` text,
	`updated_at` integer NOT NULL,
	`updated_by` text,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `receipt_engine_usage` (
	`day` text NOT NULL,
	`engine` text NOT NULL,
	`user_id` text NOT NULL,
	`requests` integer DEFAULT 0 NOT NULL,
	`successes` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`fallbacks` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `engine`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `receipt_engine_usage_engine_day_idx` ON `receipt_engine_usage` (`engine`,`day`);