import { and, desc, eq, gt, gte, inArray, isNull, like, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "../index.ts";
import {
  bkAccounts,
  bkAllocations,
  bkJournalEntries,
  bkOpenItems,
  bkOperations,
  bkPeriods,
  bkPostings,
  bkPrices,
  bkReceipts,
  bkUserPreferences,
  dirMemberships,
} from "../schema.ts";
import { contains } from "./directory.ts";
import { effectStatements, effectVoidStatements } from "./effects.ts";

type Tenantless<T> = Omit<T, "organizationId">;
type OperationValues = Tenantless<typeof bkOperations.$inferInsert>;
type EntryValues = Pick<typeof bkJournalEntries.$inferInsert, "id" | "fiscalYear" | "entryDate" | "narration">;
type PostingValues = Tenantless<Omit<typeof bkPostings.$inferInsert, "journalEntryId">>;
type OpenItemValues = Tenantless<Omit<typeof bkOpenItems.$inferInsert, "sourceOperationId" | "status">>;
type AllocationValues = Tenantless<Omit<typeof bkAllocations.$inferInsert, "status" | "createdAt">>;
type ReceiptValues = Tenantless<
  Omit<typeof bkReceipts.$inferInsert, "operationId" | "sequenceNo" | "formattedNumber" | "status" | "voidReason">
>;

/** Structurally `CommitPlan` in `@capp/core`, which computes it; this module only executes it. */
interface CommitPlan {
  operation: OperationValues & { id: string };
  promoteDraft: boolean;
  entry: (EntryValues & { id: string }) | null;
  postings: PostingValues[];
  openItems: OpenItemValues[];
  allocations: AllocationValues[];
  receipt: ReceiptValues | null;
  effects: Parameters<typeof effectStatements>[3];
}

interface VoidPlan {
  operationId: string;
  voidedByUserId: string;
  voidedAt: number;
  voidReason: string;
  entry: (EntryValues & { id: string; reversesEntryId: string }) | null;
  postings: PostingValues[];
}

/** The books' dimensions: a posting counts when it matches every one given. */
type BooksFilter = {
  fiscalNature?: "institutional" | "commercial" | undefined;
  boatId?: string | undefined;
  courseId?: string | undefined;
  partyId?: string | undefined;
};

type OperationFilter = {
  status?: (typeof bkOperations.$inferSelect)["status"];
  recipeId?: string;
  dateFrom?: string;
  dateTo?: string;
  partyId?: string;
  createdByUserId?: string;
  before?: { occurredOn: string; id: string } | undefined;
  limit?: number;
};

/** Tenant-scoped ledger queries and the two atomic writers (`db.batch`). Implements `BookkeepingRepo`. */
export function createBookkeepingRepo(db: Db, organizationId: string) {
  const tenant = (table: { organizationId: AnySQLiteColumn }) => eq(table.organizationId, organizationId);
  const batch = async (statements: Parameters<Db["batch"]>[0][number][]) => {
    const [first, ...rest] = statements;
    if (first) await db.batch([first, ...rest]);
  };

  /** Allocated so far on each open item, as a correlated subquery. */
  // Table names are spelled out: Drizzle drops the qualifier from `${column}` in single-table
  // statements, and a bare `id` inside the subquery would mean the allocation's own.
  const allocated = sql<number>`coalesce((select sum(a.amount_cents) from bk_allocations a where a.open_item_id = bk_open_items.id and a.status = 'active'), 0)`;

  /** Re-derives open/partial/settled/written_off inside the batch, so it never trusts a stale read. */
  const recomputeStatus = (where: SQL) =>
    db
      .update(bkOpenItems)
      .set({
        status: sql`case
          when ${allocated} >= original_amount_cents and exists (
            select 1 from bk_allocations a where a.open_item_id = bk_open_items.id and a.status = 'active' and a.kind = 'write_off'
          ) then 'written_off'
          when ${allocated} >= original_amount_cents then 'settled'
          when ${allocated} > 0 then 'partial'
          else 'open' end`,
      })
      .where(and(tenant(bkOpenItems), ne(bkOpenItems.status, "voided"), where));

  /**
   * Activates `pending_payment` cards whose `membership` open items are now completely paid. A debt
   * the club gave up on is not a payment: that card stays pending.
   */
  const activateSettledMemberships = (openItemsWhere: SQL) =>
    db
      .update(dirMemberships)
      .set({ status: "active" })
      .where(
        and(
          tenant(dirMemberships),
          eq(dirMemberships.status, "pending_payment"),
          sql`${dirMemberships.sourceOperationId} in (select bk_open_items.source_operation_id from bk_open_items where bk_open_items.organization_id = ${organizationId} and ${openItemsWhere})`,
          sql`not exists (select 1 from bk_open_items oi2 where oi2.organization_id = ${organizationId} and oi2.source_operation_id = dir_memberships.source_operation_id and oi2.status in ('open', 'partial', 'written_off'))`,
        ),
      );

  /** Reverts `active` cards back to `pending_payment` when a settlement is voided and leaves balance open. */
  const deactivateReopenedMemberships = (openItemsWhere: SQL) =>
    db
      .update(dirMemberships)
      .set({ status: "pending_payment" })
      .where(
        and(
          tenant(dirMemberships),
          eq(dirMemberships.status, "active"),
          sql`${dirMemberships.sourceOperationId} in (select bk_open_items.source_operation_id from bk_open_items where bk_open_items.organization_id = ${organizationId} and ${openItemsWhere})`,
          sql`exists (select 1 from bk_open_items oi2 where oi2.organization_id = ${organizationId} and oi2.source_operation_id = dir_memberships.source_operation_id and oi2.status in ('open', 'partial'))`,
        ),
      );

  const insertAllocations = (allocations: AllocationValues[]) => {
    if (allocations.length === 0) return [];
    const affectedIds = [...new Set(allocations.map((allocation) => allocation.openItemId))];
    const whereAffected = inArray(bkOpenItems.id, affectedIds);
    return [
      // One row per statement: D1 caps a statement at 100 bound parameters.
      ...allocations.map((allocation) => db.insert(bkAllocations).values({ ...allocation, organizationId })),
      recomputeStatus(whereAffected),
      activateSettledMemberships(whereAffected),
    ];
  };

  /** Entry (staging) → postings → posted: the last statement fires the balance and period triggers. */
  const postEntry = (
    entry: EntryValues & { id: string; reversesEntryId?: string },
    sourceOperationId: string,
    postings: PostingValues[],
    postedAt: number,
  ) => [
    db.insert(bkJournalEntries).values({
      ...entry,
      organizationId,
      sourceOperationId,
      status: "staging",
      // Gapless per fiscal year: allocated inside the batch, which D1 runs as one transaction.
      entryNumber: sql`(select coalesce(max(entry_number), 0) + 1 from bk_journal_entries where organization_id = ${organizationId} and fiscal_year = ${entry.fiscalYear})`,
    }),
    ...postings.map((posting) =>
      db.insert(bkPostings).values({ ...posting, organizationId, journalEntryId: entry.id }),
    ),
    db
      .update(bkJournalEntries)
      .set({ status: "posted", postedAt })
      .where(and(tenant(bkJournalEntries), eq(bkJournalEntries.id, entry.id), eq(bkJournalEntries.status, "staging"))),
  ];

  const dimensions = (filter: BooksFilter) => [
    filter.fiscalNature ? eq(bkPostings.fiscalNature, filter.fiscalNature) : undefined,
    filter.boatId ? eq(bkPostings.boatId, filter.boatId) : undefined,
    filter.courseId ? eq(bkPostings.courseId, filter.courseId) : undefined,
    filter.partyId ? eq(bkPostings.partyId, filter.partyId) : undefined,
  ];

  return {
    listAccounts: () => db.select().from(bkAccounts).where(tenant(bkAccounts)).orderBy(bkAccounts.code),

    /**
     * Per account: the balance before `from` (`priorCents` of it before `yearStart`, the fiscal
     * year `from` falls in), then debits and credits within `[from, to]`.
     */
    trialBalanceRows: (filter: BooksFilter & { from: string; to: string; yearStart: string }) =>
      db
        .select({
          accountId: bkPostings.accountId,
          priorCents: sql<number>`coalesce(sum(case when ${bkJournalEntries.entryDate} < ${filter.yearStart} then ${bkPostings.amountCents} else 0 end), 0)`,
          openingCents: sql<number>`coalesce(sum(case when ${bkJournalEntries.entryDate} < ${filter.from} then ${bkPostings.amountCents} else 0 end), 0)`,
          debitCents: sql<number>`coalesce(sum(case when ${bkJournalEntries.entryDate} >= ${filter.from} and ${bkPostings.amountCents} > 0 then ${bkPostings.amountCents} else 0 end), 0)`,
          creditCents: sql<number>`coalesce(sum(case when ${bkJournalEntries.entryDate} >= ${filter.from} and ${bkPostings.amountCents} < 0 then -${bkPostings.amountCents} else 0 end), 0)`,
        })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            lte(bkJournalEntries.entryDate, filter.to),
            ...dimensions(filter),
          ),
        )
        .groupBy(bkPostings.accountId),

    /** Movements per account, fiscal nature and month (`YYYY-MM`) within `[from, to]`. */
    monthlyMovements: (filter: BooksFilter & { from: string; to: string }) =>
      db
        .select({
          accountId: bkPostings.accountId,
          fiscalNature: bkPostings.fiscalNature,
          month: sql<string>`substr(${bkJournalEntries.entryDate}, 1, 7)`,
          amountCents: sql<number>`sum(${bkPostings.amountCents})`,
        })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            gte(bkJournalEntries.entryDate, filter.from),
            lte(bkJournalEntries.entryDate, filter.to),
            ...dimensions(filter),
          ),
        )
        .groupBy(bkPostings.accountId, bkPostings.fiscalNature, sql`substr(${bkJournalEntries.entryDate}, 1, 7)`),

    /**
     * Posted entries, newest first, that have a posting matching the dimensions; `q` searches the
     * operation's recorded facts and the postings' references. Keyset-paginated on (date, id).
     */
    listJournalEntries: (
      filter: BooksFilter & {
        from: string;
        to: string;
        q?: string | undefined;
        before?: { entryDate: string; id: string } | undefined;
        limit: number;
        oldestFirst?: boolean;
      },
    ) => {
      const matching = and(...dimensions(filter));
      return db
        .select({
          id: bkJournalEntries.id,
          fiscalYear: bkJournalEntries.fiscalYear,
          entryNumber: bkJournalEntries.entryNumber,
          entryDate: bkJournalEntries.entryDate,
          reversesEntryId: bkJournalEntries.reversesEntryId,
          operationId: bkOperations.id,
          summaryJson: bkOperations.summaryJson,
        })
        .from(bkJournalEntries)
        .innerJoin(bkOperations, eq(bkOperations.id, bkJournalEntries.sourceOperationId))
        .where(
          and(
            tenant(bkJournalEntries),
            eq(bkJournalEntries.status, "posted"),
            gte(bkJournalEntries.entryDate, filter.from),
            lte(bkJournalEntries.entryDate, filter.to),
            matching
              ? sql`exists (select 1 from ${bkPostings} where ${bkPostings.journalEntryId} = ${bkJournalEntries.id} and ${matching})`
              : undefined,
            filter.q
              ? or(
                  contains(bkOperations.summaryJson, filter.q),
                  sql`exists (select 1 from ${bkPostings} where ${bkPostings.journalEntryId} = ${bkJournalEntries.id} and ${contains(bkPostings.externalRef, filter.q)})`,
                )
              : undefined,
            filter.before
              ? or(
                  lt(bkJournalEntries.entryDate, filter.before.entryDate),
                  and(
                    eq(bkJournalEntries.entryDate, filter.before.entryDate),
                    lt(bkJournalEntries.id, filter.before.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(
          ...(filter.oldestFirst
            ? [bkJournalEntries.entryDate, bkJournalEntries.fiscalYear, bkJournalEntries.entryNumber]
            : [desc(bkJournalEntries.entryDate), desc(bkJournalEntries.id)]),
        )
        .limit(filter.limit);
    },

    /** The postings of the entries named (chunked to stay below D1's parameter cap), or of a whole period. */
    listEntryPostings: async (of: string[] | { from: string; to: string }) => {
      const selectPostings = (entryIds: string[] | { from: string; to: string }) =>
        db
          .select({
            id: bkPostings.id,
            journalEntryId: bkPostings.journalEntryId,
            accountId: bkPostings.accountId,
            amountCents: bkPostings.amountCents,
            partyId: bkPostings.partyId,
            fiscalNature: bkPostings.fiscalNature,
            boatId: bkPostings.boatId,
            courseId: bkPostings.courseId,
            externalRef: bkPostings.externalRef,
          })
          .from(bkPostings)
          .where(
            and(
              tenant(bkPostings),
              inArray(
                bkPostings.journalEntryId,
                Array.isArray(entryIds)
                  ? entryIds
                  : db
                      .select({ id: bkJournalEntries.id })
                      .from(bkJournalEntries)
                      .where(
                        and(
                          tenant(bkJournalEntries),
                          eq(bkJournalEntries.status, "posted"),
                          gte(bkJournalEntries.entryDate, entryIds.from),
                          lte(bkJournalEntries.entryDate, entryIds.to),
                        ),
                      ),
              ),
            ),
          )
          .orderBy(bkPostings.journalEntryId, bkPostings.stepIndex, bkPostings.id);
      if (!Array.isArray(of)) return selectPostings(of);
      if (of.length === 0) return [];
      const rows = [];
      for (let start = 0; start < of.length; start += 90) {
        rows.push(...(await selectPostings(of.slice(start, start + 90))));
      }
      return rows;
    },

    /** One account's postings within `[from, to]`, oldest first, with the entry and operation they belong to. */
    accountPostings: (filter: BooksFilter & { accountId: string; from: string; to: string }) =>
      db
        .select({
          id: bkPostings.id,
          entryDate: bkJournalEntries.entryDate,
          fiscalYear: bkJournalEntries.fiscalYear,
          entryNumber: bkJournalEntries.entryNumber,
          operationId: bkOperations.id,
          summaryJson: bkOperations.summaryJson,
          amountCents: bkPostings.amountCents,
          partyId: bkPostings.partyId,
          externalRef: bkPostings.externalRef,
          reconciledAt: bkPostings.reconciledAt,
        })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .innerJoin(bkOperations, eq(bkOperations.id, bkJournalEntries.sourceOperationId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            eq(bkPostings.accountId, filter.accountId),
            gte(bkJournalEntries.entryDate, filter.from),
            lte(bkJournalEntries.entryDate, filter.to),
            ...dimensions(filter),
          ),
        )
        // shortcut: a whole period of one account in one read, page it when a bank account outgrows that.
        .orderBy(bkJournalEntries.entryDate, bkJournalEntries.fiscalYear, bkJournalEntries.entryNumber, bkPostings.id),

    /** The balance of one account before `before` (counted from `since`, if given), within the dimensions. */
    accountBalanceBefore: async (filter: BooksFilter & { accountId: string; before: string; since?: string }) =>
      Number(
        (
          await db
            .select({ sumCents: sql<number>`coalesce(sum(${bkPostings.amountCents}), 0)` })
            .from(bkPostings)
            .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
            .where(
              and(
                tenant(bkPostings),
                eq(bkJournalEntries.status, "posted"),
                eq(bkPostings.accountId, filter.accountId),
                lt(bkJournalEntries.entryDate, filter.before),
                filter.since ? gte(bkJournalEntries.entryDate, filter.since) : undefined,
                ...dimensions(filter),
              ),
            )
            .get()
        )?.sumCents ?? 0,
      ),

    /**
     * Ticks (or clears, with `null`) reconciliation on one account's postings; ids of other
     * accounts are ignored. The database refuses it on accounts that are not cash or bank.
     */
    setPostingsReconciled: async (accountId: string, postingIds: string[], reconciledAt: number | null) => {
      const statements = [];
      // Chunks of 90: D1 caps a statement at 100 bound parameters.
      for (let start = 0; start < postingIds.length; start += 90) {
        statements.push(
          db
            .update(bkPostings)
            .set({ reconciledAt })
            .where(
              and(
                tenant(bkPostings),
                eq(bkPostings.accountId, accountId),
                inArray(bkPostings.id, postingIds.slice(start, start + 90)),
              ),
            ),
        );
      }
      const [first, ...rest] = statements;
      if (!first) return 0;
      // An update without `returning` answers with D1's own result: how many rows it changed.
      const results = (await db.batch([first, ...rest])) as unknown as { meta: { changes: number } }[];
      return results.reduce((total, result) => total + result.meta.changes, 0);
    },

    /** Every price, retired ones included; with `onDate`, only those in force that day. */
    listPrices: (onDate?: string) =>
      db
        .select()
        .from(bkPrices)
        .where(
          and(
            tenant(bkPrices),
            onDate
              ? and(lte(bkPrices.validFrom, onDate), or(isNull(bkPrices.retiredOn), gt(bkPrices.retiredOn, onDate)))
              : undefined,
          ),
        )
        .orderBy(bkPrices.code),

    findPrice: async (code: string) =>
      (await db
        .select()
        .from(bkPrices)
        .where(and(tenant(bkPrices), eq(bkPrices.code, code)))
        .get()) ?? undefined,

    /** Adds `price`; `retire` names a price it replaces, retired the day it starts (if still in force then). */
    insertPrice: (price: Tenantless<typeof bkPrices.$inferInsert>, retire?: string) =>
      batch([
        db.insert(bkPrices).values({ ...price, organizationId }),
        ...(retire
          ? [
              db
                .update(bkPrices)
                .set({ retiredOn: price.validFrom })
                .where(
                  and(
                    tenant(bkPrices),
                    eq(bkPrices.code, retire),
                    or(isNull(bkPrices.retiredOn), gt(bkPrices.retiredOn, price.validFrom)),
                  ),
                ),
            ]
          : []),
      ]),

    updatePrice: async (
      code: string,
      patch: Partial<
        Pick<
          typeof bkPrices.$inferInsert,
          | "name"
          | "grossAmountCents"
          | "validFrom"
          | "retiredOn"
          | "tagsJson"
          | "conditionsJson"
          | "splitsJson"
          | "defaultAccountCode"
          | "payableAccountCode"
          | "commercialAccountCode"
          | "commercialVatRateBps"
        >
      >,
    ) => {
      if (Object.keys(patch).length > 0) {
        await db
          .update(bkPrices)
          .set(patch)
          .where(and(tenant(bkPrices), eq(bkPrices.code, code)));
      }
    },

    deletePrice: async (code: string) =>
      (
        await db
          .delete(bkPrices)
          .where(and(tenant(bkPrices), eq(bkPrices.code, code)))
          .returning({ id: bkPrices.id })
      ).length > 0,

    getUserPreferences: async (userId: string): Promise<string[] | null> => {
      const row = await db
        .select({ pinnedRecipesJson: bkUserPreferences.pinnedRecipesJson })
        .from(bkUserPreferences)
        .where(and(tenant(bkUserPreferences), eq(bkUserPreferences.userId, userId)))
        .get();
      if (!row) return null;
      return JSON.parse(row.pinnedRecipesJson) as string[];
    },

    saveUserPreferences: async (userId: string, pinnedRecipes: string[] | null): Promise<string[] | null> => {
      if (pinnedRecipes === null) {
        await db.delete(bkUserPreferences).where(and(tenant(bkUserPreferences), eq(bkUserPreferences.userId, userId)));
        return null;
      }
      const pinnedRecipesJson = JSON.stringify(pinnedRecipes);
      await db
        .insert(bkUserPreferences)
        .values({ organizationId, userId, pinnedRecipesJson, updatedAt: Date.now() })
        .onConflictDoUpdate({
          target: [bkUserPreferences.organizationId, bkUserPreferences.userId],
          set: { pinnedRecipesJson, updatedAt: Date.now() },
        });
      return pinnedRecipes;
    },

    findOperation: (by: { id: string } | { idempotencyKey: string }) =>
      db
        .select()
        .from(bkOperations)
        .where(
          and(
            tenant(bkOperations),
            "id" in by ? eq(bkOperations.id, by.id) : eq(bkOperations.idempotencyKey, by.idempotencyKey),
          ),
        )
        .get(),

    listOperations: (filter: OperationFilter) =>
      db
        .select()
        .from(bkOperations)
        .where(
          and(
            tenant(bkOperations),
            filter.status ? eq(bkOperations.status, filter.status) : undefined,
            filter.recipeId ? eq(bkOperations.recipeId, filter.recipeId) : undefined,
            filter.dateFrom ? gte(bkOperations.occurredOn, filter.dateFrom) : undefined,
            filter.dateTo ? lte(bkOperations.occurredOn, filter.dateTo) : undefined,
            // shortcut: a party's operations are found by its id inside the stored input (ids are
            // unique, so no false matches); add an operation↔party table if this scan gets slow.
            filter.partyId ? like(bkOperations.inputPayloadJson, `%"${filter.partyId}"%`) : undefined,
            filter.createdByUserId ? eq(bkOperations.createdByUserId, filter.createdByUserId) : undefined,
            filter.before
              ? or(
                  lt(bkOperations.occurredOn, filter.before.occurredOn),
                  and(eq(bkOperations.occurredOn, filter.before.occurredOn), lt(bkOperations.id, filter.before.id)),
                )
              : undefined,
          ),
        )
        .orderBy(desc(bkOperations.occurredOn), desc(bkOperations.id))
        .limit(Math.min(filter.limit ?? 100, 200)),

    insertDraft: async (operation: OperationValues) => {
      await db.insert(bkOperations).values({ ...operation, organizationId });
    },

    /** Drafts never touched the ledger, so they are the only operations that can be deleted. */
    deleteDraft: async (id: string) =>
      (
        await db
          .delete(bkOperations)
          .where(and(tenant(bkOperations), eq(bkOperations.id, id), eq(bkOperations.status, "draft")))
          .returning({ id: bkOperations.id })
      ).length > 0,

    /** Posts an operation: every row below lands, or none does. */
    async commitPlan(plan: CommitPlan) {
      const { operation, entry, receipt } = plan;
      const postedAt = operation.postedAt ?? Date.now();
      await batch([
        plan.promoteDraft
          ? db
              .update(bkOperations)
              .set({
                status: "posted",
                journalEntryId: entry?.id ?? null,
                postedByUserId: operation.postedByUserId,
                postedAt,
                priceSnapshotJson: operation.priceSnapshotJson,
                paymentMetaJson: operation.paymentMetaJson,
                summaryJson: operation.summaryJson,
              })
              .where(and(tenant(bkOperations), eq(bkOperations.id, operation.id), eq(bkOperations.status, "draft")))
          : db.insert(bkOperations).values({ ...operation, organizationId }),
        ...(entry ? postEntry(entry, operation.id, plan.postings, postedAt) : []),
        ...plan.openItems.map((item) =>
          db.insert(bkOpenItems).values({ ...item, organizationId, sourceOperationId: operation.id }),
        ),
        ...effectStatements(db, organizationId, operation.id, plan.effects),
        ...insertAllocations(plan.allocations),
        ...(receipt
          ? [
              db.insert(bkReceipts).values({
                ...receipt,
                organizationId,
                operationId: operation.id,
                // Gapless per year; a voided receipt keeps its row, so its number is never reused.
                sequenceNo: sql`(select coalesce(max(sequence_no), 0) + 1 from bk_receipts where organization_id = ${organizationId} and receipt_year = ${receipt.receiptYear})`,
                formattedNumber: sql`printf('%d/%04d', ${receipt.receiptYear}, (select coalesce(max(sequence_no), 0) + 1 from bk_receipts where organization_id = ${organizationId} and receipt_year = ${receipt.receiptYear}))`,
              }),
            ]
          : []),
      ]);
    },

    /** Posts the mirrored entry and voids everything the operation created. Never deletes. */
    async voidOperation(plan: VoidPlan) {
      const id = plan.operationId;
      await batch([
        ...(plan.entry ? postEntry(plan.entry, id, plan.postings, plan.voidedAt) : []),
        db
          .update(bkOperations)
          .set({
            status: "voided",
            reversalEntryId: plan.entry?.id ?? null,
            voidedByUserId: plan.voidedByUserId,
            voidedAt: plan.voidedAt,
            voidReason: plan.voidReason,
          })
          .where(and(tenant(bkOperations), eq(bkOperations.id, id), eq(bkOperations.status, "posted"))),
        db
          .update(bkAllocations)
          .set({ status: "voided" })
          .where(and(tenant(bkAllocations), eq(bkAllocations.settlementOperationId, id))),
        // Aborts (trigger) if another operation's settlement is still allocated to one of them.
        db
          .update(bkOpenItems)
          .set({ status: "voided" })
          .where(and(tenant(bkOpenItems), eq(bkOpenItems.sourceOperationId, id))),
        recomputeStatus(
          sql`${bkOpenItems.id} in (select open_item_id from ${bkAllocations} where settlement_operation_id = ${id})`,
        ),
        deactivateReopenedMemberships(
          sql`bk_open_items.id in (select open_item_id from bk_allocations where settlement_operation_id = ${id})`,
        ),
        db
          .update(bkReceipts)
          .set({ status: "voided", voidReason: plan.voidReason })
          .where(and(tenant(bkReceipts), eq(bkReceipts.operationId, id))),
        ...effectVoidStatements(db, organizationId, id),
      ]);
    },

    /** Applies existing credit to open charges: allocations only, no journal entry. */
    applyAllocations: (allocations: AllocationValues[]) => batch(insertAllocations(allocations)),

    /** Postings of posted entries. `activeOnly` drops voided operations and their reversals. */
    listPostings: (filter: {
      partyId?: string;
      journalEntryId?: string;
      from?: string;
      to?: string;
      activeOnly?: boolean;
    }) =>
      db
        .select({
          id: bkPostings.id,
          journalEntryId: bkPostings.journalEntryId,
          operationId: bkJournalEntries.sourceOperationId,
          entryDate: bkJournalEntries.entryDate,
          stepIndex: bkPostings.stepIndex,
          accountId: bkPostings.accountId,
          amountCents: bkPostings.amountCents,
          partyId: bkPostings.partyId,
          fiscalNature: bkPostings.fiscalNature,
          boatId: bkPostings.boatId,
          courseId: bkPostings.courseId,
          externalRef: bkPostings.externalRef,
        })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .innerJoin(bkOperations, eq(bkOperations.id, bkJournalEntries.sourceOperationId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            filter.partyId ? eq(bkPostings.partyId, filter.partyId) : undefined,
            filter.journalEntryId ? eq(bkPostings.journalEntryId, filter.journalEntryId) : undefined,
            filter.from ? gte(bkJournalEntries.entryDate, filter.from) : undefined,
            filter.to ? lte(bkJournalEntries.entryDate, filter.to) : undefined,
            filter.activeOnly
              ? and(eq(bkOperations.status, "posted"), isNull(bkJournalEntries.reversesEntryId))
              : undefined,
          ),
        )
        // shortcut: unbounded read of a period's postings, aggregate in SQL when a year outgrows memory.
        .orderBy(bkJournalEntries.entryDate, bkPostings.id),

    /** Ledger balance per account over all posted entries, optionally up to a date or for one party / boat. */
    sumPostings: (filter: { before?: string; to?: string; partyId?: string; boatId?: string }) =>
      db
        .select({ accountId: bkPostings.accountId, sumCents: sql<number>`sum(${bkPostings.amountCents})` })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            filter.before ? lt(bkJournalEntries.entryDate, filter.before) : undefined,
            filter.to ? lte(bkJournalEntries.entryDate, filter.to) : undefined,
            filter.partyId ? eq(bkPostings.partyId, filter.partyId) : undefined,
            filter.boatId ? eq(bkPostings.boatId, filter.boatId) : undefined,
          ),
        )
        .groupBy(bkPostings.accountId),

    /** Every party's ledger balance per account: the directory's balance columns, in one grouped query. */
    sumPostingsByParty: (to?: string) =>
      db
        .select({
          partyId: sql<string>`${bkPostings.partyId}`,
          accountId: bkPostings.accountId,
          sumCents: sql<number>`sum(${bkPostings.amountCents})`,
        })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            sql`${bkPostings.partyId} is not null`,
            to ? lte(bkJournalEntries.entryDate, to) : undefined,
          ),
        )
        .groupBy(bkPostings.partyId, bkPostings.accountId),

    /**
     * Open items as they stood at the end of `asOf`: raised by then, less what was allocated by
     * then, settled-since included. Items already settled by then come back with nothing open.
     */
    listOpenItemsAsOf: (asOf: string) =>
      db
        .select({
          id: bkOpenItems.id,
          direction: bkOpenItems.direction,
          partyId: bkOpenItems.partyId,
          controlAccountId: bkOpenItems.controlAccountId,
          sourceOperationId: bkOpenItems.sourceOperationId,
          sourcePostingId: bkOpenItems.sourcePostingId,
          itemDate: bkOpenItems.itemDate,
          dueDate: bkOpenItems.dueDate,
          description: bkOpenItems.description,
          originalAmountCents: bkOpenItems.originalAmountCents,
          categorySplitsJson: bkOpenItems.categorySplitsJson,
          invoiceStatus: bkOpenItems.invoiceStatus,
          invoiceNumber: bkOpenItems.invoiceNumber,
          invoicedAt: bkOpenItems.invoicedAt,
          status: bkOpenItems.status,
          allocatedCents: sql<number>`coalesce((select sum(a.amount_cents) from bk_allocations a where a.open_item_id = bk_open_items.id and a.status = 'active' and a.allocation_date <= ${asOf}), 0)`,
        })
        .from(bkOpenItems)
        // shortcut: an item or allocation voided after `asOf` drops out of the past too; keep void dates if that matters.
        .where(and(tenant(bkOpenItems), ne(bkOpenItems.status, "voided"), lte(bkOpenItems.itemDate, asOf)))
        .orderBy(bkOpenItems.itemDate, bkOpenItems.id),

    /** Open items with what is already allocated. Voided ones never; settled ones only on request. */
    listOpenItems: (filter: {
      partyIds?: string[];
      direction?: (typeof bkOpenItems.$inferSelect)["direction"];
      includeSettled?: boolean;
    }) =>
      db
        .select({
          id: bkOpenItems.id,
          direction: bkOpenItems.direction,
          partyId: bkOpenItems.partyId,
          controlAccountId: bkOpenItems.controlAccountId,
          sourceOperationId: bkOpenItems.sourceOperationId,
          sourcePostingId: bkOpenItems.sourcePostingId,
          itemDate: bkOpenItems.itemDate,
          dueDate: bkOpenItems.dueDate,
          description: bkOpenItems.description,
          originalAmountCents: bkOpenItems.originalAmountCents,
          categorySplitsJson: bkOpenItems.categorySplitsJson,
          invoiceStatus: bkOpenItems.invoiceStatus,
          invoiceNumber: bkOpenItems.invoiceNumber,
          invoicedAt: bkOpenItems.invoicedAt,
          status: bkOpenItems.status,
          allocatedCents: allocated,
        })
        .from(bkOpenItems)
        .where(
          and(
            tenant(bkOpenItems),
            filter.partyIds ? inArray(bkOpenItems.partyId, filter.partyIds) : undefined,
            filter.direction ? eq(bkOpenItems.direction, filter.direction) : undefined,
            filter.includeSettled ? ne(bkOpenItems.status, "voided") : inArray(bkOpenItems.status, ["open", "partial"]),
          ),
        )
        .orderBy(bkOpenItems.itemDate, bkOpenItems.id),

    /** Records an externally issued invoice number on a receivable open item without touching posted entries. */
    setOpenItemInvoice: async (openItemId: string, invoice: { invoiceNumber: string; invoicedAt: number }) => {
      const row = await db
        .update(bkOpenItems)
        .set({
          invoiceStatus: "issued",
          invoiceNumber: invoice.invoiceNumber,
          invoicedAt: invoice.invoicedAt,
        })
        .where(
          and(
            tenant(bkOpenItems),
            eq(bkOpenItems.id, openItemId),
            eq(bkOpenItems.direction, "receivable"),
            ne(bkOpenItems.status, "voided"),
          ),
        )
        .returning({ id: bkOpenItems.id })
        .get();
      return row !== undefined;
    },

    /** Receivable open items waiting for an external invoice number. */
    listPendingInvoices: () =>
      db
        .select({
          id: bkOpenItems.id,
          direction: bkOpenItems.direction,
          partyId: bkOpenItems.partyId,
          controlAccountId: bkOpenItems.controlAccountId,
          sourceOperationId: bkOpenItems.sourceOperationId,
          sourcePostingId: bkOpenItems.sourcePostingId,
          itemDate: bkOpenItems.itemDate,
          dueDate: bkOpenItems.dueDate,
          description: bkOpenItems.description,
          originalAmountCents: bkOpenItems.originalAmountCents,
          categorySplitsJson: bkOpenItems.categorySplitsJson,
          invoiceStatus: bkOpenItems.invoiceStatus,
          invoiceNumber: bkOpenItems.invoiceNumber,
          invoicedAt: bkOpenItems.invoicedAt,
          status: bkOpenItems.status,
          allocatedCents: allocated,
        })
        .from(bkOpenItems)
        .where(and(tenant(bkOpenItems), eq(bkOpenItems.invoiceStatus, "pending"), ne(bkOpenItems.status, "voided")))
        .orderBy(bkOpenItems.itemDate, bkOpenItems.id),

    /** Chronological postings on liquid accounts (cash, bank, POS) for the Prima Nota cash export. */
    listCashMovements: (from: string, to: string) =>
      db
        .select({
          id: bkPostings.id,
          entryDate: bkJournalEntries.entryDate,
          fiscalYear: bkJournalEntries.fiscalYear,
          entryNumber: bkJournalEntries.entryNumber,
          operationId: bkJournalEntries.sourceOperationId,
          summaryJson: bkOperations.summaryJson,
          accountId: bkPostings.accountId,
          amountCents: bkPostings.amountCents,
          partyId: bkPostings.partyId,
          fiscalNature: bkPostings.fiscalNature,
          externalRef: bkPostings.externalRef,
        })
        .from(bkPostings)
        .innerJoin(bkJournalEntries, eq(bkJournalEntries.id, bkPostings.journalEntryId))
        .innerJoin(bkOperations, eq(bkOperations.id, bkJournalEntries.sourceOperationId))
        .innerJoin(bkAccounts, eq(bkAccounts.id, bkPostings.accountId))
        .where(
          and(
            tenant(bkPostings),
            eq(bkJournalEntries.status, "posted"),
            eq(bkAccounts.isLiquid, true),
            gte(bkJournalEntries.entryDate, from),
            lte(bkJournalEntries.entryDate, to),
          ),
        )
        .orderBy(bkJournalEntries.entryDate, bkJournalEntries.entryNumber, bkPostings.id),

    /** Active allocations with the open item each one settles. */
    listAllocations: (filter: { from?: string; to?: string; partyId?: string; settlementOperationId?: string }) =>
      db
        .select({
          id: bkAllocations.id,
          openItemId: bkAllocations.openItemId,
          settlementOperationId: bkAllocations.settlementOperationId,
          settlementPostingId: bkAllocations.settlementPostingId,
          allocationDate: bkAllocations.allocationDate,
          kind: bkAllocations.kind,
          amountCents: bkAllocations.amountCents,
          direction: bkOpenItems.direction,
          partyId: bkOpenItems.partyId,
          controlAccountId: bkOpenItems.controlAccountId,
          categorySplitsJson: bkOpenItems.categorySplitsJson,
        })
        .from(bkAllocations)
        .innerJoin(bkOpenItems, eq(bkOpenItems.id, bkAllocations.openItemId))
        .where(
          and(
            tenant(bkAllocations),
            eq(bkAllocations.status, "active"),
            filter.from ? gte(bkAllocations.allocationDate, filter.from) : undefined,
            filter.to ? lte(bkAllocations.allocationDate, filter.to) : undefined,
            filter.partyId ? eq(bkOpenItems.partyId, filter.partyId) : undefined,
            filter.settlementOperationId
              ? eq(bkAllocations.settlementOperationId, filter.settlementOperationId)
              : undefined,
          ),
        )
        .orderBy(bkAllocations.allocationDate, bkAllocations.id),

    listPeriods: () => db.select().from(bkPeriods).where(tenant(bkPeriods)).orderBy(bkPeriods.fiscalYear),

    /** Closing is a one-way latch: the journal triggers then refuse any entry dated inside it. */
    closePeriod: async (
      period: Pick<typeof bkPeriods.$inferInsert, "fiscalYear" | "startsOn" | "endsOn"> & {
        closedAt: number;
        closedByUserId: string;
      },
    ) => {
      const closed = { status: "closed" as const, closedAt: period.closedAt, closedByUserId: period.closedByUserId };
      await db
        .insert(bkPeriods)
        .values({ ...period, ...closed, organizationId })
        .onConflictDoUpdate({ target: [bkPeriods.organizationId, bkPeriods.fiscalYear], set: closed });
    },

    findReceipt: (by: { id: string } | { operationId: string }) =>
      db
        .select()
        .from(bkReceipts)
        .where(
          and(tenant(bkReceipts), "id" in by ? eq(bkReceipts.id, by.id) : eq(bkReceipts.operationId, by.operationId)),
        )
        .get(),
  };
}
