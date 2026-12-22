CREATE TABLE `dir_party_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dir_party_grants_org_member_party_uq` ON `dir_party_grants` (`organization_id`,`member_id`,`party_id`);--> statement-breakpoint
CREATE INDEX `dir_party_grants_org_party_idx` ON `dir_party_grants` (`organization_id`,`party_id`);--> statement-breakpoint
DROP INDEX `dir_party_invitations_organization_id_invitation_id_uq`;--> statement-breakpoint
ALTER TABLE `dir_party_invitations` ADD `kind` text DEFAULT 'self' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `dir_party_invitations_org_invitation_party_uq` ON `dir_party_invitations` (`organization_id`,`invitation_id`,`party_id`);