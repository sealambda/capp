import { sql } from "drizzle-orm";
import { type AnySQLiteColumn, check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "../auth-schema.ts";
import { createdAt, id, organizationId, recordStatus } from "./columns.ts";

// The double-entry ledger. Money is integer cents; on `bk_postings` it is signed (> 0 debit,
// < 0 credit). Business dates are `YYYY-MM-DD` text. Columns ending in `Json` hold JSON whose
// shape `@capp/core` owns. The triggers in migrations/0001_ledger_triggers.sql enforce the
// invariants (zero-sum entries, immutability, closed periods) below the application.

export const bkAccounts = sqliteTable(
  "bk_accounts",
  {
    id: id("acc"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: text("type", { enum: ["asset", "liability", "equity", "income", "expense"] }).notNull(),
    subledgerKind: text("subledger_kind", { enum: ["none", "ar", "ap", "deposit"] })
      .notNull()
      .default("none"),
    defaultFiscalNature: text("default_fiscal_nature", { enum: ["institutional", "commercial", "mixed", "none"] })
      .notNull()
      .default("none"),
    reportGroup: text("report_group").notNull(),
    isLiquid: integer("is_liquid", { mode: "boolean" }).notNull().default(false),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    /** A sub-account rolls up into this one in the books' trees. */
    parentCode: text("parent_code"),
    /** e.g. `Assets:Liquid:Bank`: the account's name in the `.beancount` export. */
    beancountName: text("beancount_name"),
  },
  (table) => [
    index("bk_accounts_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_accounts_organization_id_code_uq").on(table.organizationId, table.code),
  ],
);

/**
 * A price, on its own: no lists. `code` is its identity within the organization. Admins can add,
 * edit, and delete prices; recorded operations keep their own `priceSnapshotJson` so history
 * does not move. In force from `validFrom` up to the day before `retiredOn`.
 */
export const bkPrices = sqliteTable(
  "bk_prices",
  {
    id: id("prc"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    grossAmountCents: integer("gross_amount_cents").notNull(),
    validFrom: text("valid_from").notNull(),
    retiredOn: text("retired_on"),
    /** JSON array of free tags: a form offers the prices of its tag (e.g. `course`, `outing`). */
    tagsJson: text("tags_json").notNull().default("[]"),
    /** JSON object of the facts a price applies to (`{"headcount":"2"}`): the most specific fit is chosen. */
    conditionsJson: text("conditions_json").notNull().default("{}"),
    defaultAccountCode: text("default_account_code").notNull(),
    payableAccountCode: text("payable_account_code"),
    commercialAccountCode: text("commercial_account_code"),
    commercialVatRateBps: integer("commercial_vat_rate_bps").notNull().default(0),
    splitsJson: text("splits_json"),
    createdAt: createdAt(),
  },
  (table) => [
    index("bk_prices_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_prices_organization_id_code_uq").on(table.organizationId, table.code),
    check("bk_prices_gross_positive", sql`${table.grossAmountCents} > 0`),
  ],
);

export const bkPeriods = sqliteTable(
  "bk_periods",
  {
    id: id("per"),
    organizationId: organizationId(),
    fiscalYear: integer("fiscal_year").notNull(),
    startsOn: text("starts_on").notNull(),
    endsOn: text("ends_on").notNull(),
    status: text("status", { enum: ["open", "closed"] })
      .notNull()
      .default("open"),
    closedAt: integer("closed_at", { mode: "number" }),
    closedByUserId: text("closed_by_user_id"),
  },
  (table) => [
    index("bk_periods_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_periods_organization_id_fiscal_year_uq").on(table.organizationId, table.fiscalYear),
  ],
);

export const bkOperations = sqliteTable(
  "bk_operations",
  {
    id: id("opr"),
    organizationId: organizationId(),
    recipeId: text("recipe_id").notNull(),
    recipeVersion: integer("recipe_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status", { enum: ["draft", "posted", "voided"] }).notNull(),
    occurredOn: text("occurred_on").notNull(),
    inputPayloadJson: text("input_payload_json").notNull(),
    /** SHA-256 of the canonical input: a retry with the same key but another payload is a conflict. */
    payloadHash: text("payload_hash").notNull(),
    priceSnapshotJson: text("price_snapshot_json").notNull().default("[]"),
    paymentMetaJson: text("payment_meta_json"),
    /** Language-neutral facts the one-sentence confirmation is rendered from (`@capp/i18n`). */
    summaryJson: text("summary_json").notNull(),
    channel: text("channel", { enum: ["ui", "cli", "mcp_agent", "api"] }).notNull(),
    createdByUserId: text("created_by_user_id").notNull(),
    createdAt: createdAt(),
    postedByUserId: text("posted_by_user_id"),
    postedAt: integer("posted_at", { mode: "number" }),
    voidedByUserId: text("voided_by_user_id"),
    voidedAt: integer("voided_at", { mode: "number" }),
    voidReason: text("void_reason"),
    journalEntryId: text("journal_entry_id"),
    reversalEntryId: text("reversal_entry_id"),
  },
  (table) => [
    index("bk_operations_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_operations_organization_id_idempotency_key_uq").on(table.organizationId, table.idempotencyKey),
    index("bk_operations_organization_id_status_occurred_on_idx").on(
      table.organizationId,
      table.status,
      table.occurredOn,
    ),
  ],
);

export const bkJournalEntries = sqliteTable(
  "bk_journal_entries",
  {
    id: id("jrn"),
    organizationId: organizationId(),
    fiscalYear: integer("fiscal_year").notNull(),
    entryNumber: integer("entry_number").notNull(),
    entryDate: text("entry_date").notNull(),
    narration: text("narration").notNull(),
    sourceOperationId: text("source_operation_id")
      .notNull()
      .references(() => bkOperations.id),
    reversesEntryId: text("reverses_entry_id").references((): AnySQLiteColumn => bkJournalEntries.id),
    status: text("status", { enum: ["staging", "posted"] }).notNull(),
    postedAt: integer("posted_at", { mode: "number" }),
  },
  (table) => [
    index("bk_journal_entries_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_journal_entries_organization_id_fiscal_year_entry_number_uq").on(
      table.organizationId,
      table.fiscalYear,
      table.entryNumber,
    ),
    index("bk_journal_entries_organization_id_entry_date_idx").on(table.organizationId, table.entryDate),
    // One entry and at most one reversal per operation: a concurrent second approval or void
    // fails its whole batch here instead of double-posting.
    uniqueIndex("bk_journal_entries_source_operation_uq")
      .on(table.sourceOperationId)
      .where(sql`${table.reversesEntryId} is null`),
    uniqueIndex("bk_journal_entries_reverses_entry_uq")
      .on(table.reversesEntryId)
      .where(sql`${table.reversesEntryId} is not null`),
    // Foreign keys and triggers look rows up by parent id alone, whatever the organization: without
    // an index that starts there, each one reads every organization's rows. Same for the ones below.
    index("bk_journal_entries_source_operation_id_idx").on(table.sourceOperationId),
  ],
);

export const bkPostings = sqliteTable(
  "bk_postings",
  {
    id: id("pst"),
    organizationId: organizationId(),
    journalEntryId: text("journal_entry_id")
      .notNull()
      .references(() => bkJournalEntries.id),
    accountId: text("account_id")
      .notNull()
      .references(() => bkAccounts.id),
    amountCents: integer("amount_cents").notNull(),
    /** Which primitive of the operation emitted the posting: each step is a balanced group. */
    stepIndex: integer("step_index").notNull(),
    partyId: text("party_id"),
    fiscalNature: text("fiscal_nature", { enum: ["institutional", "commercial", "none"] }).notNull(),
    boatId: text("boat_id"),
    courseId: text("course_id"),
    valueDate: text("value_date"),
    externalRef: text("external_ref"),
    bankReconciliationId: text("bank_reconciliation_id"),
    reconciledAt: integer("reconciled_at", { mode: "number" }),
  },
  (table) => [
    index("bk_postings_organization_id_id_idx").on(table.organizationId, table.id),
    index("bk_postings_organization_id_account_id_party_id_idx").on(
      table.organizationId,
      table.accountId,
      table.partyId,
    ),
    index("bk_postings_organization_id_journal_entry_id_idx").on(table.organizationId, table.journalEntryId),
    index("bk_postings_organization_id_boat_id_idx").on(table.organizationId, table.boatId),
    index("bk_postings_organization_id_course_id_idx").on(table.organizationId, table.courseId),
    index("bk_postings_journal_entry_id_idx").on(table.journalEntryId),
    check("bk_postings_amount_non_zero", sql`${table.amountCents} != 0`),
  ],
);

export const bkOpenItems = sqliteTable(
  "bk_open_items",
  {
    id: id("oit"),
    organizationId: organizationId(),
    direction: text("direction", { enum: ["receivable", "payable"] }).notNull(),
    partyId: text("party_id").notNull(),
    controlAccountId: text("control_account_id")
      .notNull()
      .references(() => bkAccounts.id),
    sourceOperationId: text("source_operation_id").notNull(),
    sourcePostingId: text("source_posting_id").notNull(),
    itemDate: text("item_date").notNull(),
    /** When it falls due (invoices); aging counts from here, or from `itemDate` without one. */
    dueDate: text("due_date"),
    description: text("description").notNull(),
    originalAmountCents: integer("original_amount_cents").notNull(),
    categorySplitsJson: text("category_splits_json").notNull(),
    /** Mutable metadata for externally issued invoices (does not alter immutable journal postings). */
    invoiceStatus: text("invoice_status", { enum: ["not_required", "pending", "issued"] })
      .notNull()
      .default("not_required"),
    invoiceNumber: text("invoice_number"),
    invoicedAt: integer("invoiced_at", { mode: "number" }),
    status: text("status", { enum: ["open", "partial", "settled", "written_off", "voided"] })
      .notNull()
      .default("open"),
  },
  (table) => [
    index("bk_open_items_organization_id_id_idx").on(table.organizationId, table.id),
    index("bk_open_items_organization_id_party_id_direction_status_idx").on(
      table.organizationId,
      table.partyId,
      table.direction,
      table.status,
    ),
    index("bk_open_items_org_invoice_status_idx")
      .on(table.organizationId, table.invoiceStatus)
      .where(sql`${table.invoiceStatus} = 'pending'`),
    check("bk_open_items_original_positive", sql`${table.originalAmountCents} > 0`),
  ],
);

export const bkAllocations = sqliteTable(
  "bk_allocations",
  {
    id: id("alc"),
    organizationId: organizationId(),
    openItemId: text("open_item_id")
      .notNull()
      .references(() => bkOpenItems.id),
    settlementOperationId: text("settlement_operation_id").notNull(),
    settlementPostingId: text("settlement_posting_id").notNull(),
    allocationDate: text("allocation_date").notNull(),
    kind: text("kind", {
      enum: ["cash_payment", "bank_payment", "pos_payment", "credit_note", "netting", "write_off"],
    }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    status: recordStatus(),
    createdAt: createdAt(),
  },
  (table) => [
    index("bk_allocations_organization_id_id_idx").on(table.organizationId, table.id),
    index("bk_allocations_organization_id_open_item_id_status_idx").on(
      table.organizationId,
      table.openItemId,
      table.status,
    ),
    index("bk_allocations_organization_id_allocation_date_kind_status_idx").on(
      table.organizationId,
      table.allocationDate,
      table.kind,
      table.status,
    ),
    index("bk_allocations_open_item_id_status_idx").on(table.openItemId, table.status),
    index("bk_allocations_settlement_posting_id_status_idx").on(table.settlementPostingId, table.status),
    check("bk_allocations_amount_positive", sql`${table.amountCents} > 0`),
  ],
);

export const bkReceipts = sqliteTable(
  "bk_receipts",
  {
    id: id("rcp"),
    organizationId: organizationId(),
    receiptYear: integer("receipt_year").notNull(),
    sequenceNo: integer("sequence_no").notNull(),
    formattedNumber: text("formatted_number").notNull(),
    issueDate: text("issue_date").notNull(),
    operationId: text("operation_id")
      .notNull()
      .references(() => bkOperations.id),
    beneficiaryPartyId: text("beneficiary_party_id").notNull(),
    payerName: text("payer_name").notNull(),
    payerTaxCode: text("payer_tax_code"),
    paymentMethod: text("payment_method").notNull(),
    totalCents: integer("total_cents").notNull(),
    linesJson: text("lines_json").notNull(),
    /** JSON array of jurisdiction-specific legal notices snapshotted when the receipt was issued. */
    legalNotesJson: text("legal_notes_json").notNull().default("[]"),
    /** The organization's legal name, address and tax codes when it was issued; null when it had no tax code yet. */
    issuerJson: text("issuer_json"),
    status: text("status", { enum: ["issued", "voided"] })
      .notNull()
      .default("issued"),
    voidReason: text("void_reason"),
    createdAt: createdAt(),
  },
  (table) => [
    index("bk_receipts_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_receipts_organization_id_receipt_year_sequence_no_uq").on(
      table.organizationId,
      table.receiptYear,
      table.sequenceNo,
    ),
    uniqueIndex("bk_receipts_organization_id_operation_id_uq").on(table.organizationId, table.operationId),
    index("bk_receipts_operation_id_idx").on(table.operationId),
  ],
);

/** Per-user, per-organization UI preferences (e.g. which booking operations are pinned to the dock). */
export const bkUserPreferences = sqliteTable(
  "bk_user_preferences",
  {
    id: id("upr"),
    organizationId: organizationId(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pinnedRecipesJson: text("pinned_recipes_json").notNull().default("[]"),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [
    index("bk_user_preferences_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("bk_user_preferences_organization_id_user_id_uq").on(table.organizationId, table.userId),
  ],
);
