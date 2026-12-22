-- Custom SQL migration file, put your code below! --
-- Ledger invariants enforced below the application: even a buggy service call cannot corrupt the
-- books. Each RAISE message is a code that @capp/core maps to a typed domain error.

-- 1. Posting an entry requires zero-sum, at least two postings and an open accounting period.
CREATE TRIGGER trg_bk_journal_entry_post_check
BEFORE UPDATE OF status ON bk_journal_entries
WHEN NEW.status = 'posted' AND OLD.status = 'staging'
BEGIN
  SELECT CASE
    WHEN (SELECT COUNT(*) FROM bk_postings WHERE journal_entry_id = NEW.id) < 2
      OR (SELECT COALESCE(SUM(amount_cents), 1) FROM bk_postings WHERE journal_entry_id = NEW.id) != 0
    THEN RAISE(ABORT, 'JOURNAL_ENTRY_UNBALANCED')
  END;

  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM bk_periods
      WHERE organization_id = NEW.organization_id
        AND status = 'closed'
        AND NEW.entry_date BETWEEN starts_on AND ends_on
    )
    THEN RAISE(ABORT, 'ACCOUNTING_PERIOD_CLOSED')
  END;
END;
--> statement-breakpoint

-- 2. No direct insert as 'posted': every entry passes through staging -> posted.
CREATE TRIGGER trg_bk_journal_entry_no_direct_post
BEFORE INSERT ON bk_journal_entries
WHEN NEW.status != 'staging'
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_MUST_STAGE_FIRST');
END;
--> statement-breakpoint

-- 3. Posted journal entries are immutable.
CREATE TRIGGER trg_bk_journal_entry_immutable_upd
BEFORE UPDATE ON bk_journal_entries
WHEN OLD.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_IMMUTABLE');
END;
--> statement-breakpoint

CREATE TRIGGER trg_bk_journal_entry_immutable_del
BEFORE DELETE ON bk_journal_entries
WHEN OLD.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_IMMUTABLE');
END;
--> statement-breakpoint

-- 4. Postings under a posted entry cannot be inserted or deleted. Only their reconciliation columns
--    may change, and only on liquid accounts. `IS NOT` compares nullable columns safely (`!=` with a
--    NULL is never true).
CREATE TRIGGER trg_bk_postings_no_ins_after_post
BEFORE INSERT ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = NEW.journal_entry_id) = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'POSTINGS_IMMUTABLE');
END;
--> statement-breakpoint

CREATE TRIGGER trg_bk_postings_no_del_after_post
BEFORE DELETE ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = OLD.journal_entry_id) = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'POSTINGS_IMMUTABLE');
END;
--> statement-breakpoint

CREATE TRIGGER trg_bk_postings_only_reconcile_upd
BEFORE UPDATE ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = OLD.journal_entry_id) = 'posted'
BEGIN
  SELECT CASE
    WHEN NEW.id IS NOT OLD.id
      OR NEW.organization_id IS NOT OLD.organization_id
      OR NEW.journal_entry_id IS NOT OLD.journal_entry_id
      OR NEW.account_id IS NOT OLD.account_id
      OR NEW.amount_cents IS NOT OLD.amount_cents
      OR NEW.step_index IS NOT OLD.step_index
      OR NEW.party_id IS NOT OLD.party_id
      OR NEW.fiscal_nature IS NOT OLD.fiscal_nature
      OR NEW.boat_id IS NOT OLD.boat_id
      OR NEW.course_id IS NOT OLD.course_id
      OR NEW.value_date IS NOT OLD.value_date
      OR NEW.external_ref IS NOT OLD.external_ref
    THEN RAISE(ABORT, 'POSTINGS_IMMUTABLE')
    WHEN (NEW.reconciled_at IS NOT OLD.reconciled_at OR NEW.bank_reconciliation_id IS NOT OLD.bank_reconciliation_id)
      AND (SELECT is_liquid FROM bk_accounts WHERE id = OLD.account_id) = 0
    THEN RAISE(ABORT, 'POSTING_NOT_RECONCILABLE')
  END;
END;
--> statement-breakpoint

-- 5. Allocations stay within the open item and within the posting that settles it, whatever two
--    concurrent requests each believed when they read the balances.
CREATE TRIGGER trg_bk_allocations_guard
BEFORE INSERT ON bk_allocations
BEGIN
  SELECT CASE
    WHEN (SELECT status FROM bk_open_items WHERE id = NEW.open_item_id) = 'voided'
    THEN RAISE(ABORT, 'OPEN_ITEM_VOIDED')
    WHEN NEW.amount_cents
        + (SELECT COALESCE(SUM(amount_cents), 0) FROM bk_allocations
           WHERE open_item_id = NEW.open_item_id AND status = 'active')
      > (SELECT original_amount_cents FROM bk_open_items WHERE id = NEW.open_item_id)
    THEN RAISE(ABORT, 'OPEN_ITEM_OVERALLOCATED')
    WHEN NEW.amount_cents
        + (SELECT COALESCE(SUM(amount_cents), 0) FROM bk_allocations
           WHERE settlement_posting_id = NEW.settlement_posting_id AND status = 'active')
      > COALESCE((SELECT ABS(amount_cents) FROM bk_postings WHERE id = NEW.settlement_posting_id), 0)
    THEN RAISE(ABORT, 'SETTLEMENT_OVERALLOCATED')
  END;
END;
--> statement-breakpoint

-- 6. An open item cannot be voided while a settlement is still allocated to it. A void first
--    voids the operation's own allocations, so whatever is left belongs to another operation.
CREATE TRIGGER trg_bk_open_items_void_guard
BEFORE UPDATE OF status ON bk_open_items
WHEN NEW.status = 'voided' AND OLD.status != 'voided'
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM bk_allocations WHERE open_item_id = OLD.id AND status = 'active')
    THEN RAISE(ABORT, 'DOWNSTREAM_ALLOCATIONS_EXIST')
  END;
END;
