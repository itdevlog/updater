PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`host` text NOT NULL,
	`port` integer DEFAULT 22 NOT NULL,
	`username` text NOT NULL,
	`authMethod` text DEFAULT 'key' NOT NULL,
	`keyFile` text,
	`passwordEncrypted` text,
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
	`lastCheckCompletedAt` integer,
	`lastCheckErrorAt` integer,
	`lastAptCheckAt` integer,
	`lastAptCompletedAt` integer,
	`lastAptErrorAt` integer,
	`lastSuccessfulCheckAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_servers`("id", "name", "host", "port", "username", "authMethod", "keyFile", "passwordEncrypted", "hostKeyFingerprint", "tags", "osName", "osVersion", "dockerVersion", "composeVersion", "systemdAvailable", "aptAvailable", "status", "lastSeenAt", "lastError", "packagesCheckedAt", "rebootRequired", "lastCheckAt", "lastCheckCompletedAt", "lastCheckErrorAt", "lastAptCheckAt", "lastAptCompletedAt", "lastAptErrorAt", "lastSuccessfulCheckAt", "createdAt", "updatedAt") SELECT "id", "name", "host", "port", "username", 'key', "keyFile", NULL, "hostKeyFingerprint", "tags", "osName", "osVersion", "dockerVersion", "composeVersion", "systemdAvailable", "aptAvailable", "status", "lastSeenAt", "lastError", "packagesCheckedAt", "rebootRequired", "lastCheckAt", "lastCheckCompletedAt", "lastCheckErrorAt", "lastAptCheckAt", "lastAptCompletedAt", "lastAptErrorAt", "lastSuccessfulCheckAt", "createdAt", "updatedAt" FROM `servers`;--> statement-breakpoint
DROP TABLE `servers`;--> statement-breakpoint
ALTER TABLE `__new_servers` RENAME TO `servers`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `servers_host_port_username_unique` ON `servers` (`host`,`port`,`username`);--> statement-breakpoint
CREATE INDEX `servers_status_idx` ON `servers` (`status`);