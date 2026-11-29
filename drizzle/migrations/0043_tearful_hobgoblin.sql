ALTER TABLE `orders` ADD `medusa_cart_id` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `medusa_order_id` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `medusa_display_id` integer;--> statement-breakpoint
ALTER TABLE `orders` ADD `medusa_order_url` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `link_pago_url` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `link_pago_vence_at` integer;--> statement-breakpoint
CREATE INDEX `orders_medusa_cart_idx` ON `orders` (`medusa_cart_id`);