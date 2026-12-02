CREATE TABLE `ssh_keys` (
	`name` text PRIMARY KEY NOT NULL,
	`keyType` text,
	`passphraseEncrypted` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
