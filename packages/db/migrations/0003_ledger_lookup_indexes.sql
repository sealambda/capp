ALTER TABLE `bk_receipts` ADD `issuer_json` text;--> statement-breakpoint
CREATE INDEX `bk_receipts_operation_id_idx` ON `bk_receipts` (`operation_id`);--> statement-breakpoint
CREATE INDEX `bk_allocations_open_item_id_status_idx` ON `bk_allocations` (`open_item_id`,`status`);--> statement-breakpoint
CREATE INDEX `bk_allocations_settlement_posting_id_status_idx` ON `bk_allocations` (`settlement_posting_id`,`status`);--> statement-breakpoint
CREATE INDEX `bk_journal_entries_source_operation_id_idx` ON `bk_journal_entries` (`source_operation_id`);--> statement-breakpoint
CREATE INDEX `bk_postings_journal_entry_id_idx` ON `bk_postings` (`journal_entry_id`);--> statement-breakpoint
CREATE INDEX `mem_requests_operation_id_idx` ON `mem_requests` (`operation_id`);