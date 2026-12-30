CREATE TABLE `dir_instructor_compliance` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`season_year` integer NOT NULL,
	`rasd_registered` integer DEFAULT false NOT NULL,
	`rasd_registered_at` integer,
	`collaboration_agreement_status` text DEFAULT 'missing' NOT NULL,
	`collaboration_agreement_signed_at` integer,
	`training_card_status` text DEFAULT 'to_issue' NOT NULL,
	`training_card_membership_id` text,
	`compensation_declaration_status` text DEFAULT 'missing' NOT NULL,
	`notes` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`training_card_membership_id`) REFERENCES `dir_memberships`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `dir_instructor_compliance_organization_id_id_idx` ON `dir_instructor_compliance` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `dir_instructor_compliance_org_party_year_uq` ON `dir_instructor_compliance` (`organization_id`,`party_id`,`season_year`);--> statement-breakpoint
ALTER TABLE `bk_open_items` ADD `invoice_status` text DEFAULT 'not_required' NOT NULL;--> statement-breakpoint
ALTER TABLE `bk_open_items` ADD `invoice_number` text;--> statement-breakpoint
ALTER TABLE `bk_open_items` ADD `invoiced_at` integer;--> statement-breakpoint
CREATE INDEX `bk_open_items_org_invoice_status_idx` ON `bk_open_items` (`organization_id`,`invoice_status`) WHERE "bk_open_items"."invoice_status" = 'pending';--> statement-breakpoint
ALTER TABLE `crs_course_templates` ADD `outing_grants_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `crs_courses` ADD `kind` text DEFAULT 'course' NOT NULL;--> statement-breakpoint
ALTER TABLE `crs_courses` ADD `beneficiary_party_id` text REFERENCES dir_parties(id);--> statement-breakpoint
ALTER TABLE `crs_enrollments` ADD `revoked_by_operation_id` text;--> statement-breakpoint
ALTER TABLE `crs_outing_credits` ADD `enrollment_id` text REFERENCES crs_enrollments(id);--> statement-breakpoint
ALTER TABLE `crs_outing_credits` ADD `bucket` text DEFAULT 'generic' NOT NULL;--> statement-breakpoint
ALTER TABLE `crs_outing_credits` ADD `unit_value_cents` integer;--> statement-breakpoint
ALTER TABLE `crs_outing_credits` ADD `kind` text DEFAULT 'grant' NOT NULL;--> statement-breakpoint
CREATE INDEX `crs_outing_credits_org_party_bucket_idx` ON `crs_outing_credits` (`organization_id`,`party_id`,`bucket`);--> statement-breakpoint
ALTER TABLE `dir_memberships` ADD `issuance_operation_id` text;--> statement-breakpoint
ALTER TABLE `flt_boat_logs` ADD `activity_type` text DEFAULT 'course' NOT NULL;--> statement-breakpoint
ALTER TABLE `flt_boat_logs` ADD `course_id` text REFERENCES crs_courses(id);--> statement-breakpoint
ALTER TABLE `flt_boat_logs` ADD `parked_party_ids_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
UPDATE `crs_course_templates` SET `outing_grants_json` = json_array(json_object('bucket', 'generic', 'count', `included_outings`, 'faceValueCents', null)) WHERE `included_outings` > 0 AND `outing_grants_json` = '[]';--> statement-breakpoint
UPDATE `crs_outing_credits` SET `kind` = 'use' WHERE `quantity` < 0;
