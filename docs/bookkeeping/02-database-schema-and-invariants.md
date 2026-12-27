## 1. Conventions (Inherited from `capp`)

* **Primary keys:** Text IDs with 3-letter prefix + UUIDv7 (`pty_`, `mem_`, `bot_`, `crs_`, `enr_`, `log_`, `acc_`, `prc_`, `prl_`, `per_`, `opr_`, `jrn_`, `pst_`, `oit_`, `alc_`, `rcp_`).


* **Timestamps:** Integer Unix milliseconds UTC (`integer(..., { mode: "number" })`).


* **Business dates:** ISO-8601 date strings `YYYY-MM-DD` (`text`) to avoid timezone boundary bugs.
* **Money:** Integer cents (`integer`), never floats. On `bk_postings`, signed (`> 0` = DR, `< 0` = CR).
* **Tenancy:** Every table has `organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" })` and index `(organizationId, id)`.



## 2. Minimal Directory, Fleet and Courses Schema (`packages/db/src/schema/{directory,fleet,courses}.ts`)

Three slices, one table prefix each (`dir_`, `flt_`, `crs_`); kept intentionally minimal now:

| Table | Columns | Key Indexes / Constraints |
| --- | --- | --- |
| `dir_parties` | `id`, `organizationId`, `userId` (nullable FK -> `user.id`), `code` (nullable, e.g. `"UISP"`), `kind` (`person | organization`), `displayName`, `taxCode` (nullable), `birthYear` (nullable int), `tagsJson` (JSON `string[]`), `active` (bool), `createdAt`, `updatedAt` | `UNIQUE(organizationId, userId)` (partial where `userId IS NOT NULL`); `UNIQUE(organizationId, code)` (partial where `code IS NOT NULL`) |
| `dir_memberships` | `id`, `organizationId`, `partyId` (FK -> `dir_parties`), `seasonYear` (int), `cardType` (tenant-configured code from `mem_card_types`), `validFrom` (YYYY-MM-DD), `validTo` (YYYY-MM-DD), `graceUntil`, `sourceOperationId` (nullable), `status` (`active | voided`), `createdAt` | `UNIQUE(organizationId, partyId, seasonYear, cardType)` (partial where `status = 'active'`) |
| `mem_card_types` | `id`, `organizationId`, `code`, `name`, `description`, `isBase`, `requiresMedicalCert`, `requestable` (bool, default true: offered when joining or renewing online), `federationPartyCode`, `periodEndMonth`, `periodEndDay`, `graceDays`, `sortOrder`, `active` | `UNIQUE(organizationId, code)` |
| `flt_boats` | `id`, `organizationId`, `code`, `name`, `chartered` (bool: the school pays to use it), `tagsJson` (JSON `string[]`, free), `active` (bool), `createdAt` | `UNIQUE(organizationId, code)` |
| `crs_course_templates` | `id`, `organizationId`, `code`, `name`, `defaultPriceCode`, `defaultAccountCode`, `variantsJson` (`{code, name, priceCode}[]`), `includedOutings` (int, default `0`), `active`, `createdAt` | `UNIQUE(organizationId, code)` |
| `crs_courses` | `id`, `organizationId`, `templateId` (nullable FK -> `crs_course_templates`), `code`, `name`, `startDate`, `priceCodeOverride`, `priceCentsOverride`, `active` (bool), `createdAt` | `UNIQUE(organizationId, code)` |
| `crs_enrollments` | `id`, `organizationId`, `partyId`, `courseId`, `variant` (nullable code from template's `variants`), `sourceOperationId`, `status` (`active | voided`), `createdAt` | `INDEX(organizationId, courseId)` |
| `crs_outing_credits` | `id`, `organizationId`, `partyId`, `courseId` (the course that granted them; null when used), `quantity` (positive when granted, `-1` when used), `sourceOperationId`, `status` (`active | voided`), `createdAt` | `INDEX(organizationId, partyId)`. Outings left = the sum of the active rows. |
| `flt_boat_logs` | `id`, `organizationId`, `boatId`, `date`, `instructorPartyId`, `participantPartyIdsJson` (JSON `string[]`), `notes`, `sourceOperationId`, `status` (`active | voided`), `createdAt` | `INDEX(organizationId, boatId, date)` |

## 3. Bookkeeping Schema (`packages/db/src/schema/bookkeeping.ts`)

| Table | Columns | Constraints & Indexes |
| --- | --- | --- |
| `bk_accounts` | `id`, `organizationId`, `code` (e.g. `"1010"`), `name`, `type` (`asset | liability | equity | income | expense`), `subledgerKind` (`none | ar | ap | deposit`), `defaultFiscalNature` (`institutional | commercial | mixed | none`), `reportGroup`, `isLiquid` (bool), `active` (bool) | `UNIQUE(organizationId, code)` |
| `bk_prices` | `id`, `organizationId`, `code` (for good: never reused), `name`, `grossAmountCents` (int `> 0`, never updated: trigger `PRICE_IMMUTABLE`), `validFrom`, `retiredOn` (nullable: first day no longer in force), `tagsJson` (JSON array), `conditionsJson` (JSON object of facts, e.g. `{"headcount":"2"}`), `defaultAccountCode`, `payableAccountCode` (nullable), `commercialAccountCode` (nullable), `commercialVatRateBps` (int, default `0`), `splitsJson` (nullable JSON array of `{accountCode, partyId | partyCode, amountCents}`, one per party: on a liability it is collected for a federation, on an expense it is what a supplier costs; what the club keeps is never stored), `createdAt` | `UNIQUE(organizationId, code)` |
| `bk_periods` | `id`, `organizationId`, `fiscalYear` (int), `startsOn`, `endsOn`, `status` (`open | closed`), `closedAt` (nullable), `closedByUserId` (nullable) | `UNIQUE(organizationId, fiscalYear)` |
| `bk_operations` | `id`, `organizationId`, `recipeId`, `recipeVersion` (int), `idempotencyKey`, `status` (`draft | posted | voided`), `occurredOn`, `inputPayloadJson`, `payloadHash` (SHA-256 of canonical input for conflict check), `priceSnapshotJson`, `paymentMetaJson` (nullable: method, payer, provider ref), `channel` (`ui | cli | mcp_agent`), `createdByUserId`, `createdAt`, `postedByUserId`, `postedAt`, `voidedByUserId`, `voidedAt`, `voidReason`, `journalEntryId` (nullable), `reversalEntryId` (nullable) | `UNIQUE(organizationId, idempotencyKey)`; `INDEX(organizationId, status, occurredOn)` |
| `bk_journal_entries` | `id`, `organizationId`, `fiscalYear` (int), `entryNumber` (int), `entryDate`, `narration`, `sourceOperationId` (FK -> `bk_operations`), `reversesEntryId` (nullable FK -> `bk_journal_entries`), `status` (`staging | posted`), `postedAt` | `UNIQUE(organizationId, fiscalYear, entryNumber)`; `INDEX(organizationId, entryDate)` |
| `bk_postings` | `id`, `organizationId`, `journalEntryId` (FK -> `bk_journal_entries`), `accountId` (FK -> `bk_accounts`), `amountCents` (int, `CHECK(amount_cents != 0)`), `partyId` (nullable), `fiscalNature` (`institutional | commercial | none`), `boatId` (nullable), `courseId` (nullable), `valueDate` (nullable), `externalRef` (nullable), `bankReconciliationId` (nullable), `reconciledAt` (nullable) | `INDEX(organizationId, accountId, partyId)`; `INDEX(organizationId, journalEntryId)`; `INDEX(organizationId, boatId)`; `INDEX(organizationId, courseId)` |
| `bk_open_items` | `id`, `organizationId`, `direction` (`receivable | payable`), `partyId`, `controlAccountId` (FK -> `bk_accounts`), `sourceOperationId`, `sourcePostingId`, `itemDate`, `description`, `originalAmountCents` (`CHECK > 0`), `categorySplitsJson` (JSON `{accountId, fiscalNature, boatId?, courseId?, amountCents}[]`), `status` (`open | partial | settled | written_off | voided`) | `INDEX(organizationId, partyId, direction, status)` |
| `bk_allocations` | `id`, `organizationId`, `openItemId` (FK -> `bk_open_items`), `settlementOperationId`, `settlementPostingId`, `allocationDate`, `kind` (`cash_payment | bank_payment | pos_payment | credit_note | netting | write_off`), `amountCents` (`CHECK > 0`), `status` (`active | voided`), `createdAt` | `INDEX(organizationId, openItemId, status)`; `INDEX(organizationId, allocationDate, kind, status)` |
| `bk_receipts` | `id`, `organizationId`, `receiptYear` (int), `sequenceNo` (int), `formattedNumber` (e.g. `"2026/0001"`), `issueDate`, `operationId` (FK -> `bk_operations`), `beneficiaryPartyId`, `payerName`, `payerTaxCode` (nullable), `paymentMethod`, `totalCents` (int), `linesJson`, `legalNotesJson` (JSON `string[]`), `status` (`issued | voided`), `voidReason` (nullable), `createdAt` | `UNIQUE(organizationId, receiptYear, sequenceNo)`; `UNIQUE(organizationId, operationId)` |

## 4. Database-Enforced Invariants (SQLite Triggers in `0001_ledger_triggers.sql` and `0002_tenant_deletion.sql`)

Append these triggers to the Drizzle migration so even a buggy service call cannot corrupt the ledger:

```sql
-- 1. Enforce zero-sum, minimum 2 postings, and open accounting period when posting an entry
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

-- 2. Prevent direct insert as 'posted' (must pass through staging -> posted)
CREATE TRIGGER trg_bk_journal_entry_no_direct_post
BEFORE INSERT ON bk_journal_entries
WHEN NEW.status != 'staging'
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_MUST_STAGE_FIRST');
END;

-- 3. Immutability: posted journal entries cannot be updated or deleted
CREATE TRIGGER trg_bk_journal_entry_immutable_upd
BEFORE UPDATE ON bk_journal_entries
WHEN OLD.status = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_IMMUTABLE');
END;

CREATE TRIGGER trg_bk_journal_entry_immutable_del
BEFORE DELETE ON bk_journal_entries
WHEN OLD.status = 'posted'
  AND EXISTS (SELECT 1 FROM organization WHERE id = OLD.organization_id) -- else the whole tenant is being deleted
BEGIN
  SELECT RAISE(ABORT, 'JOURNAL_ENTRY_IMMUTABLE');
END;

-- 4. Immutability: postings under a posted journal entry cannot be inserted, updated (except reconciliation link), or deleted
CREATE TRIGGER trg_bk_postings_no_ins_after_post
BEFORE INSERT ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = NEW.journal_entry_id) = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'POSTINGS_IMMUTABLE');
END;

CREATE TRIGGER trg_bk_postings_no_del_after_post
BEFORE DELETE ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = OLD.journal_entry_id) = 'posted'
  AND EXISTS (SELECT 1 FROM organization WHERE id = OLD.organization_id)
BEGIN
  SELECT RAISE(ABORT, 'POSTINGS_IMMUTABLE');
END;

CREATE TRIGGER trg_bk_postings_only_reconcile_upd
BEFORE UPDATE ON bk_postings
WHEN (SELECT status FROM bk_journal_entries WHERE id = OLD.journal_entry_id) = 'posted'
  AND (
    NEW.account_id != OLD.account_id
    OR NEW.amount_cents != OLD.amount_cents
    OR COALESCE(NEW.party_id, '') != COALESCE(OLD.party_id, '')
    OR NEW.fiscal_nature != OLD.fiscal_nature
  )
BEGIN
  SELECT RAISE(ABORT, 'POSTINGS_IMMUTABLE');
END;

```

## 5. Atomic `db.batch()` Commit & Void Algorithms (`packages/db/src/tenant/bookkeeping.ts`)

### `commitPlan(plan: CommitPlan)`

Executes one `db.batch([...])` containing, in exact order:

1. `INSERT INTO bk_operations ...` (or `UPDATE bk_operations SET status = 'posted', journal_entry_id = ? WHERE id = ? AND status = 'draft'` when approving a draft).
2. `INSERT INTO bk_journal_entries (..., entry_number, status) VALUES (..., (SELECT COALESCE(MAX(entry_number), 0) + 1 FROM bk_journal_entries WHERE organization_id = ? AND fiscal_year = ?), 'staging')`.
3. One `INSERT INTO bk_postings ...` per posting in `plan.postings`.
4. `UPDATE bk_journal_entries SET status = 'posted', posted_at = ? WHERE id = ? AND status = 'staging'` *(fires balance & period triggers)*.
5. `INSERT INTO bk_open_items ...` for each created open item.
6. `INSERT INTO bk_allocations ...` for each allocation, plus `UPDATE bk_open_items SET status = ? WHERE id = ?` for each touched open item.
7. If `plan.receipt` exists: `INSERT INTO bk_receipts (..., sequence_no, formatted_number) VALUES (..., (SELECT COALESCE(MAX(sequence_no), 0) + 1 FROM bk_receipts WHERE organization_id = ? AND receipt_year = ?), printf('%d/%04d', ?, (SELECT COALESCE(MAX(sequence_no), 0) + 1 FROM bk_receipts WHERE organization_id = ? AND receipt_year = ?)))`.
8. Domain side-effect statements (`dir_memberships`, `crs_enrollments`, `flt_boat_logs`).

### `voidOperation(plan: VoidPlan)`

Pre-check (before batch):

* Operation must be `posted`.
* Target `entryDate` must not be in a `closed` period.
* No `OpenItem` created by this operation may have active `Allocation`s whose `settlementOperationId != operation.id` (otherwise throw `DownstreamAllocationsExistError`).

Executes one `db.batch([...])`:

1. Insert mirrored reversal `bk_journal_entries` (`status = 'staging'`, `reversesEntryId = orig.journalEntryId`).
2. Insert negated `bk_postings` (`amountCents = -orig.amountCents`).
3. Flip reversal entry to `status = 'posted'`.
4. Update `bk_operations` (`status = 'voided'`, `reversalEntryId`, `voidedByUserId`, `voidedAt`, `voidReason`).
5. Mark `bk_open_items` created by this op as `voided`; mark `bk_allocations` created by this op as `voided` and recompute status (`open`/`partial`) of any previously settled parent open items; mark `bk_receipts` for this op as `voided`; mark domain side effects (`dir_memberships`, `crs_enrollments`, `flt_boat_logs`) with `sourceOperationId = op.id` as `voided`.
