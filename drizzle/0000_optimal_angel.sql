CREATE TABLE `job_logs` (
	`jobId` text NOT NULL,
	`seq` integer NOT NULL,
	`stream` text NOT NULL,
	`chunk` text NOT NULL,
	`createdAt` integer NOT NULL,
	PRIMARY KEY(`jobId`, `seq`),
	FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `job_logs_job_seq_idx` ON `job_logs` (`jobId`,`seq`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`serverId` text NOT NULL,
	`serviceId` text,
	`batchId` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`createdAt` integer NOT NULL,
	`startedAt` integer,
	`finishedAt` integer,
	`exitCode` integer,
	`errorCode` text,
	`errorMessage` text,
	`logBytes` integer DEFAULT 0 NOT NULL,
	`createdBy` text DEFAULT 'user' NOT NULL,
	`cancelRequestedAt` integer,
	`payload` text,
	`result` text,
	FOREIGN KEY (`serverId`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`serviceId`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `jobs_status_created_idx` ON `jobs` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `jobs_server_created_idx` ON `jobs` (`serverId`,"createdAt" desc);--> statement-breakpoint
CREATE INDEX `jobs_service_created_idx` ON `jobs` (`serviceId`,"createdAt" desc);--> statement-breakpoint
CREATE INDEX `jobs_batch_idx` ON `jobs` (`batchId`);--> statement-breakpoint
CREATE TABLE `package_updates` (
	`serverId` text NOT NULL,
	`package` text NOT NULL,
	`currentVersion` text NOT NULL,
	`newVersion` text NOT NULL,
	`isSecurity` integer DEFAULT false NOT NULL,
	`checkedAt` integer NOT NULL,
	PRIMARY KEY(`serverId`, `package`),
	FOREIGN KEY (`serverId`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `package_updates_server_idx` ON `package_updates` (`serverId`);--> statement-breakpoint
CREATE TABLE `servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`host` text NOT NULL,
	`port` integer DEFAULT 22 NOT NULL,
	`username` text NOT NULL,
	`keyFile` text NOT NULL,
	`hostKeyFingerprint` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`osName` text,
	`osVersion` text,
	`dockerVersion` text,
	`composeVersion` text,
	`systemdAvailable` integer DEFAULT false NOT NULL,
	`aptAvailable` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'unknown' NOT NULL,
	`lastSeenAt` integer,
	`lastError` text,
	`packagesCheckedAt` integer,
	`rebootRequired` integer DEFAULT false NOT NULL,
	`lastCheckAt` integer,
	`lastAptCheckAt` integer,
	`lastSuccessfulCheckAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `servers_host_port_username_unique` ON `servers` (`host`,`port`,`username`);--> statement-breakpoint
CREATE INDEX `servers_status_idx` ON `servers` (`status`);--> statement-breakpoint
CREATE TABLE `service_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`serviceId` text NOT NULL,
	`checkedAt` integer NOT NULL,
	`status` text NOT NULL,
	`currentVersion` text,
	`availableVersion` text,
	`details` text DEFAULT '{}' NOT NULL,
	FOREIGN KEY (`serviceId`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `service_checks_service_checked_idx` ON `service_checks` (`serviceId`,"checkedAt" desc);--> statement-breakpoint
CREATE TABLE `services` (
	`id` text PRIMARY KEY NOT NULL,
	`serverId` text NOT NULL,
	`type` text NOT NULL,
	`name` text NOT NULL,
	`identifier` text NOT NULL,
	`path` text,
	`config` text DEFAULT '{}' NOT NULL,
	`state` text DEFAULT 'discovered' NOT NULL,
	`previousState` text,
	`status` text DEFAULT 'unknown' NOT NULL,
	`currentVersion` text,
	`availableVersion` text,
	`updateAvailable` integer DEFAULT false NOT NULL,
	`lastCheckedAt` integer,
	`lastAppliedAt` integer,
	`lastError` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`serverId`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `services_server_type_identifier_unique` ON `services` (`serverId`,`type`,`identifier`);--> statement-breakpoint
CREATE INDEX `services_server_state_idx` ON `services` (`serverId`,`state`);--> statement-breakpoint
CREATE INDEX `services_state_status_idx` ON `services` (`state`,`status`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updatedAt` integer NOT NULL
);
