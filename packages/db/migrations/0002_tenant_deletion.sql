-- Custom migration: the ledger stays immutable for as long as its organization exists, and goes with
-- it when the organization is deleted. SQLite removes the parent row before it runs the cascades, so
-- only a delete that started from `organization` finds no organization here.
DROP TRIGGER trg_bk_journal_entry_immutable_del;
--> statement-breakpoint

CREATE TRIGGER trg_bk_journal_entry_immutable_del
BEFORE DELETE ON bk_journal_entries
WHEN OLD.status = 'posted'
  AND EXISTS (SELECT 1 FROM organization WHERE id = OLD.organization_id)
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_IMMUTABLE');
END;
--> statement-breakpoint

DROP TRIGGER trg_bk_postings_no_del_after_post;
--> statement-breakpoint

CREATE TRIGGER trg_bk_postings_no_del_after_post
BEFORE DELETE ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = OLD.journal_entry_id) = 'posted'
  AND EXISTS (SELECT 1 FROM organization WHERE id = OLD.organization_id)
BEGIN
  SELECT RAISE(ABORT, 'POSTINGS_IMMUTABLE');
END;
