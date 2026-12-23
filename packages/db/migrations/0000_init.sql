CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE TABLE `invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`inviter_id` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inviter_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `invitation_organizationId_idx` ON `invitation` (`organization_id`);--> statement-breakpoint
CREATE INDEX `invitation_email_idx` ON `invitation` (`email`);--> statement-breakpoint
CREATE TABLE `member` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `member_organizationId_idx` ON `member` (`organization_id`);--> statement-breakpoint
CREATE INDEX `member_userId_idx` ON `member` (`user_id`);--> statement-breakpoint
CREATE TABLE `organization` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`logo` text,
	`created_at` integer NOT NULL,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_slug_unique` ON `organization` (`slug`);--> statement-breakpoint
CREATE TABLE `rate_limit` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`count` integer NOT NULL,
	`last_request` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_limit_key_unique` ON `rate_limit` (`key`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	`active_organization_id` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);--> statement-breakpoint
CREATE TABLE `bk_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`subledger_kind` text DEFAULT 'none' NOT NULL,
	`default_fiscal_nature` text DEFAULT 'none' NOT NULL,
	`report_group` text NOT NULL,
	`is_liquid` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`parent_code` text,
	`beancount_name` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `bk_accounts_organization_id_id_idx` ON `bk_accounts` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_accounts_organization_id_code_uq` ON `bk_accounts` (`organization_id`,`code`);--> statement-breakpoint
CREATE TABLE `bk_allocations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`open_item_id` text NOT NULL,
	`settlement_operation_id` text NOT NULL,
	`settlement_posting_id` text NOT NULL,
	`allocation_date` text NOT NULL,
	`kind` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`open_item_id`) REFERENCES `bk_open_items`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "bk_allocations_amount_positive" CHECK("bk_allocations"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE INDEX `bk_allocations_organization_id_id_idx` ON `bk_allocations` (`organization_id`,`id`);--> statement-breakpoint
CREATE INDEX `bk_allocations_organization_id_open_item_id_status_idx` ON `bk_allocations` (`organization_id`,`open_item_id`,`status`);--> statement-breakpoint
CREATE INDEX `bk_allocations_organization_id_allocation_date_kind_status_idx` ON `bk_allocations` (`organization_id`,`allocation_date`,`kind`,`status`);--> statement-breakpoint
CREATE TABLE `bk_journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`fiscal_year` integer NOT NULL,
	`entry_number` integer NOT NULL,
	`entry_date` text NOT NULL,
	`narration` text NOT NULL,
	`source_operation_id` text NOT NULL,
	`reverses_entry_id` text,
	`status` text NOT NULL,
	`posted_at` integer,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_operation_id`) REFERENCES `bk_operations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reverses_entry_id`) REFERENCES `bk_journal_entries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bk_journal_entries_organization_id_id_idx` ON `bk_journal_entries` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_journal_entries_organization_id_fiscal_year_entry_number_uq` ON `bk_journal_entries` (`organization_id`,`fiscal_year`,`entry_number`);--> statement-breakpoint
CREATE INDEX `bk_journal_entries_organization_id_entry_date_idx` ON `bk_journal_entries` (`organization_id`,`entry_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_journal_entries_source_operation_uq` ON `bk_journal_entries` (`source_operation_id`) WHERE "bk_journal_entries"."reverses_entry_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `bk_journal_entries_reverses_entry_uq` ON `bk_journal_entries` (`reverses_entry_id`) WHERE "bk_journal_entries"."reverses_entry_id" is not null;--> statement-breakpoint
CREATE TABLE `bk_open_items` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`direction` text NOT NULL,
	`party_id` text NOT NULL,
	`control_account_id` text NOT NULL,
	`source_operation_id` text NOT NULL,
	`source_posting_id` text NOT NULL,
	`item_date` text NOT NULL,
	`due_date` text,
	`description` text NOT NULL,
	`original_amount_cents` integer NOT NULL,
	`category_splits_json` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`control_account_id`) REFERENCES `bk_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "bk_open_items_original_positive" CHECK("bk_open_items"."original_amount_cents" > 0)
);
--> statement-breakpoint
CREATE INDEX `bk_open_items_organization_id_id_idx` ON `bk_open_items` (`organization_id`,`id`);--> statement-breakpoint
CREATE INDEX `bk_open_items_organization_id_party_id_direction_status_idx` ON `bk_open_items` (`organization_id`,`party_id`,`direction`,`status`);--> statement-breakpoint
CREATE TABLE `bk_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`recipe_id` text NOT NULL,
	`recipe_version` integer NOT NULL,
	`idempotency_key` text NOT NULL,
	`status` text NOT NULL,
	`occurred_on` text NOT NULL,
	`input_payload_json` text NOT NULL,
	`payload_hash` text NOT NULL,
	`price_snapshot_json` text DEFAULT '[]' NOT NULL,
	`payment_meta_json` text,
	`summary_json` text NOT NULL,
	`channel` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`posted_by_user_id` text,
	`posted_at` integer,
	`voided_by_user_id` text,
	`voided_at` integer,
	`void_reason` text,
	`journal_entry_id` text,
	`reversal_entry_id` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `bk_operations_organization_id_id_idx` ON `bk_operations` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_operations_organization_id_idempotency_key_uq` ON `bk_operations` (`organization_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `bk_operations_organization_id_status_occurred_on_idx` ON `bk_operations` (`organization_id`,`status`,`occurred_on`);--> statement-breakpoint
CREATE TABLE `bk_periods` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`fiscal_year` integer NOT NULL,
	`starts_on` text NOT NULL,
	`ends_on` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`closed_at` integer,
	`closed_by_user_id` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `bk_periods_organization_id_id_idx` ON `bk_periods` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_periods_organization_id_fiscal_year_uq` ON `bk_periods` (`organization_id`,`fiscal_year`);--> statement-breakpoint
CREATE TABLE `bk_postings` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`journal_entry_id` text NOT NULL,
	`account_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`step_index` integer NOT NULL,
	`party_id` text,
	`fiscal_nature` text NOT NULL,
	`boat_id` text,
	`course_id` text,
	`value_date` text,
	`external_ref` text,
	`bank_reconciliation_id` text,
	`reconciled_at` integer,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`journal_entry_id`) REFERENCES `bk_journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `bk_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "bk_postings_amount_non_zero" CHECK("bk_postings"."amount_cents" != 0)
);
--> statement-breakpoint
CREATE INDEX `bk_postings_organization_id_id_idx` ON `bk_postings` (`organization_id`,`id`);--> statement-breakpoint
CREATE INDEX `bk_postings_organization_id_account_id_party_id_idx` ON `bk_postings` (`organization_id`,`account_id`,`party_id`);--> statement-breakpoint
CREATE INDEX `bk_postings_organization_id_journal_entry_id_idx` ON `bk_postings` (`organization_id`,`journal_entry_id`);--> statement-breakpoint
CREATE INDEX `bk_postings_organization_id_boat_id_idx` ON `bk_postings` (`organization_id`,`boat_id`);--> statement-breakpoint
CREATE INDEX `bk_postings_organization_id_course_id_idx` ON `bk_postings` (`organization_id`,`course_id`);--> statement-breakpoint
CREATE TABLE `bk_prices` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`gross_amount_cents` integer NOT NULL,
	`valid_from` text NOT NULL,
	`retired_on` text,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`conditions_json` text DEFAULT '{}' NOT NULL,
	`default_account_code` text NOT NULL,
	`payable_account_code` text,
	`commercial_account_code` text,
	`commercial_vat_rate_bps` integer DEFAULT 0 NOT NULL,
	`splits_json` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "bk_prices_gross_positive" CHECK("bk_prices"."gross_amount_cents" > 0)
);
--> statement-breakpoint
CREATE INDEX `bk_prices_organization_id_id_idx` ON `bk_prices` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_prices_organization_id_code_uq` ON `bk_prices` (`organization_id`,`code`);--> statement-breakpoint
CREATE TABLE `bk_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`receipt_year` integer NOT NULL,
	`sequence_no` integer NOT NULL,
	`formatted_number` text NOT NULL,
	`issue_date` text NOT NULL,
	`operation_id` text NOT NULL,
	`beneficiary_party_id` text NOT NULL,
	`payer_name` text NOT NULL,
	`payer_tax_code` text,
	`payment_method` text NOT NULL,
	`total_cents` integer NOT NULL,
	`lines_json` text NOT NULL,
	`legal_notes_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'issued' NOT NULL,
	`void_reason` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`operation_id`) REFERENCES `bk_operations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bk_receipts_organization_id_id_idx` ON `bk_receipts` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_receipts_organization_id_receipt_year_sequence_no_uq` ON `bk_receipts` (`organization_id`,`receipt_year`,`sequence_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_receipts_organization_id_operation_id_uq` ON `bk_receipts` (`organization_id`,`operation_id`);--> statement-breakpoint
CREATE TABLE `bk_user_preferences` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`pinned_recipes_json` text DEFAULT '[]' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `bk_user_preferences_organization_id_id_idx` ON `bk_user_preferences` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bk_user_preferences_organization_id_user_id_uq` ON `bk_user_preferences` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `crs_course_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`price_tag` text DEFAULT 'corso' NOT NULL,
	`default_price_code` text,
	`default_account_code` text NOT NULL,
	`variants_json` text DEFAULT '[]' NOT NULL,
	`pricing_tiers_json` text DEFAULT '[]' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `crs_course_templates_organization_id_id_idx` ON `crs_course_templates` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `crs_course_templates_organization_id_code_uq` ON `crs_course_templates` (`organization_id`,`code`);--> statement-breakpoint
CREATE TABLE `crs_courses` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`start_date` text,
	`template_id` text,
	`default_price_code` text,
	`default_price_cents` integer,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`template_id`) REFERENCES `crs_course_templates`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `crs_courses_organization_id_id_idx` ON `crs_courses` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `crs_courses_organization_id_code_uq` ON `crs_courses` (`organization_id`,`code`);--> statement-breakpoint
CREATE INDEX `crs_courses_organization_id_template_id_idx` ON `crs_courses` (`organization_id`,`template_id`);--> statement-breakpoint
CREATE TABLE `crs_enrollments` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`course_id` text NOT NULL,
	`variant` text,
	`price_cents` integer,
	`source_operation_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`course_id`) REFERENCES `crs_courses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `crs_enrollments_organization_id_id_idx` ON `crs_enrollments` (`organization_id`,`id`);--> statement-breakpoint
CREATE INDEX `crs_enrollments_organization_id_course_id_idx` ON `crs_enrollments` (`organization_id`,`course_id`);--> statement-breakpoint
CREATE TABLE `crm_consent_purposes` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`channel` text DEFAULT 'email' NOT NULL,
	`show_on_join_form` integer DEFAULT true NOT NULL,
	`show_in_portal` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `crm_consent_purposes_org_id_idx` ON `crm_consent_purposes` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `crm_consent_purposes_org_code_uq` ON `crm_consent_purposes` (`organization_id`,`code`);--> statement-breakpoint
CREATE TABLE `crm_segments` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`match_mode` text DEFAULT 'all' NOT NULL,
	`rules_json` text DEFAULT '[]' NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `crm_segments_org_id_idx` ON `crm_segments` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `dir_party_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`purpose_code` text NOT NULL,
	`granted` integer NOT NULL,
	`source` text DEFAULT 'staff' NOT NULL,
	`notice_version` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dir_party_consents_org_party_purpose_uq` ON `dir_party_consents` (`organization_id`,`party_id`,`purpose_code`);--> statement-breakpoint
CREATE INDEX `dir_party_consents_org_purpose_granted_idx` ON `dir_party_consents` (`organization_id`,`purpose_code`,`granted`);--> statement-breakpoint
CREATE TABLE `dir_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`season_year` integer NOT NULL,
	`card_type` text NOT NULL,
	`valid_from` text NOT NULL,
	`valid_to` text NOT NULL,
	`grace_until` text NOT NULL,
	`federation_status` text DEFAULT 'not_applicable' NOT NULL,
	`external_card_number` text,
	`issued_at` integer,
	`source_operation_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `dir_memberships_organization_id_id_idx` ON `dir_memberships` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `dir_memberships_active_season_card_uq` ON `dir_memberships` (`organization_id`,`party_id`,`season_year`,`card_type`) WHERE "dir_memberships"."status" in ('pending_payment', 'active');--> statement-breakpoint
CREATE TABLE `dir_parties` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text,
	`code` text,
	`kind` text NOT NULL,
	`display_name` text NOT NULL,
	`first_name` text,
	`last_name` text,
	`birth_date` text,
	`birth_place` text,
	`birth_province` text,
	`notes` text,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`crm_tags_json` text DEFAULT '[]' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`idempotency_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `dir_parties_organization_id_id_idx` ON `dir_parties` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `dir_parties_organization_id_idempotency_key_uq` ON `dir_parties` (`organization_id`,`idempotency_key`) WHERE "dir_parties"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `dir_parties_organization_id_user_id_uq` ON `dir_parties` (`organization_id`,`user_id`) WHERE "dir_parties"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `dir_parties_organization_id_code_uq` ON `dir_parties` (`organization_id`,`code`) WHERE "dir_parties"."code" is not null;--> statement-breakpoint
CREATE TABLE `dir_party_addresses` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`label` text DEFAULT 'residence' NOT NULL,
	`street` text NOT NULL,
	`postal_code` text,
	`city` text NOT NULL,
	`province` text,
	`country` text DEFAULT 'IT' NOT NULL,
	`is_primary` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dir_party_addresses_org_party_idx` ON `dir_party_addresses` (`organization_id`,`party_id`);--> statement-breakpoint
CREATE TABLE `dir_party_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`channel` text NOT NULL,
	`value` text NOT NULL,
	`label` text DEFAULT 'personal' NOT NULL,
	`is_preferred` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dir_party_contacts_org_party_channel_idx` ON `dir_party_contacts` (`organization_id`,`party_id`,`channel`);--> statement-breakpoint
CREATE INDEX `dir_party_contacts_org_channel_value_idx` ON `dir_party_contacts` (`organization_id`,`channel`,`value`);--> statement-breakpoint
CREATE UNIQUE INDEX `dir_party_contacts_org_party_channel_value_uq` ON `dir_party_contacts` (`organization_id`,`party_id`,`channel`,`value`);--> statement-breakpoint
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
CREATE TABLE `dir_party_identifiers` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`issuer` text,
	`issued_on` text,
	`expires_on` text,
	`is_primary` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dir_party_identifiers_org_party_idx` ON `dir_party_identifiers` (`organization_id`,`party_id`);--> statement-breakpoint
CREATE INDEX `dir_party_identifiers_org_kind_value_idx` ON `dir_party_identifiers` (`organization_id`,`kind`,`value`);--> statement-breakpoint
CREATE UNIQUE INDEX `dir_party_identifiers_org_cf_uq` ON `dir_party_identifiers` (`organization_id`,`value`) WHERE "dir_party_identifiers"."kind" = 'codice_fiscale';--> statement-breakpoint
CREATE TABLE `dir_party_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`invitation_id` text NOT NULL,
	`kind` text DEFAULT 'self' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invitation_id`) REFERENCES `invitation`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dir_party_invitations_organization_id_id_idx` ON `dir_party_invitations` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `dir_party_invitations_org_invitation_party_uq` ON `dir_party_invitations` (`organization_id`,`invitation_id`,`party_id`);--> statement-breakpoint
CREATE INDEX `dir_party_invitations_organization_id_party_id_idx` ON `dir_party_invitations` (`organization_id`,`party_id`);--> statement-breakpoint
CREATE TABLE `flt_boat_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`boat_id` text NOT NULL,
	`date` text NOT NULL,
	`instructor_party_id` text NOT NULL,
	`participant_party_ids_json` text DEFAULT '[]' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`source_operation_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`boat_id`) REFERENCES `flt_boats`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`instructor_party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `flt_boat_logs_organization_id_id_idx` ON `flt_boat_logs` (`organization_id`,`id`);--> statement-breakpoint
CREATE INDEX `flt_boat_logs_organization_id_boat_id_date_idx` ON `flt_boat_logs` (`organization_id`,`boat_id`,`date`);--> statement-breakpoint
CREATE TABLE `flt_boats` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`chartered` integer DEFAULT false NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `flt_boats_organization_id_id_idx` ON `flt_boats` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `flt_boats_organization_id_code_uq` ON `flt_boats` (`organization_id`,`code`);--> statement-breakpoint
CREATE TABLE `mem_card_types` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`is_base` integer DEFAULT false NOT NULL,
	`requires_medical_cert` integer DEFAULT false NOT NULL,
	`federation_party_code` text,
	`period_end_month` integer NOT NULL,
	`period_end_day` integer NOT NULL,
	`grace_days` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mem_card_types_organization_id_id_idx` ON `mem_card_types` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mem_card_types_organization_id_code_uq` ON `mem_card_types` (`organization_id`,`code`);--> statement-breakpoint
CREATE TABLE `mem_medical_certificates` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`party_id` text NOT NULL,
	`kind` text DEFAULT 'non_agonistico' NOT NULL,
	`issued_on` text NOT NULL,
	`expires_on` text NOT NULL,
	`file_storage_key` text NOT NULL,
	`file_name` text NOT NULL,
	`file_mime_type` text NOT NULL,
	`status` text DEFAULT 'pending_review' NOT NULL,
	`reviewed_by_user_id` text,
	`reviewed_at` integer,
	`rejection_reason` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mem_medical_certificates_org_party_status_idx` ON `mem_medical_certificates` (`organization_id`,`party_id`,`status`);--> statement-breakpoint
CREATE INDEX `mem_medical_certificates_org_status_created_idx` ON `mem_medical_certificates` (`organization_id`,`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `mem_member_records` (
	`party_id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`guardian_name` text,
	`initiative` text,
	`statute_accepted_at` integer,
	`privacy_notice_version` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mem_member_records_organization_id_party_id_idx` ON `mem_member_records` (`organization_id`,`party_id`);--> statement-breakpoint
CREATE TABLE `mem_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'submitted' NOT NULL,
	`party_id` text,
	`matched_party_id` text,
	`match_reason` text,
	`season_year` integer NOT NULL,
	`requested_cards_json` text NOT NULL,
	`applicant_payload_json` text NOT NULL,
	`signed_pdf_storage_key` text,
	`medical_cert_storage_key` text,
	`medical_cert_file_name` text,
	`medical_cert_mime_type` text,
	`medical_cert_issued_on` text,
	`medical_cert_kind` text,
	`payment_method_hint` text DEFAULT 'bank_transfer' NOT NULL,
	`operation_id` text,
	`reviewed_by_user_id` text,
	`reviewed_at` integer,
	`rejection_reason` text,
	`idempotency_key` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`matched_party_id`) REFERENCES `dir_parties`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`operation_id`) REFERENCES `bk_operations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mem_requests_org_status_created_idx` ON `mem_requests` (`organization_id`,`status`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `mem_requests_org_idempotency_key_uq` ON `mem_requests` (`organization_id`,`idempotency_key`) WHERE "mem_requests"."idempotency_key" is not null;--> statement-breakpoint
CREATE TABLE `org_api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`key_prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`scopes_json` text DEFAULT '[]' NOT NULL,
	`created_by_user_id` text NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `org_api_keys_key_hash_uq` ON `org_api_keys` (`key_hash`);--> statement-breakpoint
CREATE INDEX `org_api_keys_org_revoked_idx` ON `org_api_keys` (`organization_id`,`revoked_at`);