CREATE TABLE `crs_outing_credits` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`course_id` text,
	`quantity` integer NOT NULL,
	`source_operation_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`course_id`) REFERENCES `crs_courses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `crs_outing_credits_organization_id_id_idx` ON `crs_outing_credits` (`organization_id`,`id`);--> statement-breakpoint
CREATE INDEX `crs_outing_credits_organization_id_party_id_idx` ON `crs_outing_credits` (`organization_id`,`party_id`);--> statement-breakpoint
ALTER TABLE `crs_course_templates` ADD `included_outings` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `mem_card_types` ADD `requestable` integer DEFAULT true NOT NULL;