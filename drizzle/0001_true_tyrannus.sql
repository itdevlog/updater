CREATE TABLE `batch_items` (
	`id` text PRIMARY KEY NOT NULL,
	`batchId` text NOT NULL,
	`position` integer NOT NULL,
	`serviceId` text NOT NULL,
	`outcome` text NOT NULL,
	`jobId` text,
	`errorCode` text,
	`errorMessage` text,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `batch_items_batch_position_unique` ON `batch_items` (`batchId`,`position`);--> statement-breakpoint
CREATE INDEX `batch_items_batch_idx` ON `batch_items` (`batchId`);--> statement-breakpoint
CREATE INDEX `batch_items_service_idx` ON `batch_items` (`serviceId`);--> statement-breakpoint
ALTER TABLE `servers` ADD `lastCheckCompletedAt` integer;--> statement-breakpoint
ALTER TABLE `servers` ADD `lastCheckErrorAt` integer;--> statement-breakpoint
ALTER TABLE `servers` ADD `lastAptCompletedAt` integer;--> statement-breakpoint
ALTER TABLE `servers` ADD `lastAptErrorAt` integer;