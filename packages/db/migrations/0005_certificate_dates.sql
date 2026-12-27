PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mem_medical_certificates` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`kind` text DEFAULT 'non_agonistico' NOT NULL,
	`issued_on` text,
	`expires_on` text NOT NULL,
	`file_storage_key` text,
	`file_name` text,
	`file_mime_type` text,
	`status` text DEFAULT 'pending_review' NOT NULL,
	`reviewed_by_user_id` text,
	`reviewed_at` integer,
	`rejection_reason` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_mem_medical_certificates`("id", "organization_id", "party_id", "kind", "issued_on", "expires_on", "file_storage_key", "file_name", "file_mime_type", "status", "reviewed_by_user_id", "reviewed_at", "rejection_reason", "created_at") SELECT "id", "organization_id", "party_id", "kind", "issued_on", "expires_on", "file_storage_key", "file_name", "file_mime_type", "status", "reviewed_by_user_id", "reviewed_at", "rejection_reason", "created_at" FROM `mem_medical_certificates`;--> statement-breakpoint
DROP TABLE `mem_medical_certificates`;--> statement-breakpoint
ALTER TABLE `__new_mem_medical_certificates` RENAME TO `mem_medical_certificates`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `mem_medical_certificates_org_party_status_idx` ON `mem_medical_certificates` (`organization_id`,`party_id`,`status`);--> statement-breakpoint
CREATE INDEX `mem_medical_certificates_org_status_created_idx` ON `mem_medical_certificates` (`organization_id`,`status`,`created_at`);