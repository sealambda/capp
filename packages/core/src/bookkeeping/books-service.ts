import { z } from "zod";
import type { DirectoryAdminPort } from "../directory/ports.ts";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors.ts";
import { type Actor, authorize } from "../rbac.ts";
import {
  computeAccountRegister,
  computeAging,
  computeBalanceSheet,
  computeIncomeStatement,
  computeTrialBalance,
  monthsBetween,
} from "./books.ts";
import { toBeancount } from "./exports/beancount.ts";
import {
  balanceSheetSheet,
  type CashMovementLine,
  cashLedgerSheet,
  incomeStatementSheet,
  type JournalLine,
  journalSheet,
  openItemsSheet,
  rendicontoSheet,
  trialBalanceSheet,
  vatRegisterSheet,
  WORKBOOK_SHEETS,
  type WorkbookSheet,
} from "./exports/workbook.ts";
import { buildXlsx, type Sheet } from "./exports/xlsx.ts";
import type {
  BookkeepingRepo,
  BooksDimensions,
  CoursesPort,
  FleetPort,
  JournalPostingView,
  OrgProfilePort,
} from "./ports.ts";
import type { BookkeepingService } from "./service.ts";
import { fiscalYearBounds, fiscalYearOf, hasTag, type OperationSummary, parseJson, todayInTimeZone } from "./types.ts";

const id = z.string().min(1).max(64);

/** What every books view is narrowed by. Without `from`/`to`, the fiscal year (this one by default). */
export const booksFilter = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  fiscalNature: z.enum(["institutional", "commercial"]).optional(),
  boatId: id.optional(),
  courseId: id.optional(),
  partyId: id.optional(),
});
export type BooksFilter = z.output<typeof booksFilter>;

/**
 * The accountant's workbench: trial balance, income statement, balance sheet, journal, account
 * registers with bank reconciliation, open items, and the exports (.xlsx, .beancount).
 * Read-only for the ledger, except for ticking postings reconciled.
 */
export function createBooksService(deps: {
  actor: Actor;
  repo: BookkeepingRepo;
  directory: Pick<DirectoryAdminPort, "listParties">;
  fleet: Pick<FleetPort, "listBoats">;
  courses: Pick<CoursesPort, "listCourses">;
  profile: OrgProfilePort;
  /** The fiscal reports the workbook includes. */
  reports: Pick<BookkeepingService, "rendiconto" | "registroIvaMinori">;
  /** An operation's summary as an Italian sentence: the journal's narration in exports. */
  describe: (summary: OperationSummary) => string;
  now?: () => number;
}) {
  const { actor, repo } = deps;
  const now = deps.now ?? Date.now;
  const organization = { organizationId: actor.organizationId };
  const today = (timeZone: string) => todayInTimeZone(timeZone, now());

  const read = async (filter: BooksFilter) => {
    authorize(actor, "bk:books:read", organization);
    const profile = await deps.profile.getProfile();
    const year = filter.year ?? fiscalYearOf(filter.to ?? today(profile.timeZone), profile.fiscalYearStartMonth);
    const bounds = fiscalYearBounds(year, profile.fiscalYearStartMonth);
    const from = filter.from ?? bounds.startsOn;
    const to = filter.to ?? bounds.endsOn;
    if (from > to) throw new ValidationError("The period ends before it starts");
    const dimensions: BooksDimensions = {
      fiscalNature: filter.fiscalNature,
      boatId: filter.boatId,
      courseId: filter.courseId,
      partyId: filter.partyId,
    };
    // Where the fiscal year `from` falls in starts: income and expenses count from there.
    const yearStart = fiscalYearBounds(
      fiscalYearOf(from, profile.fiscalYearStartMonth),
      profile.fiscalYearStartMonth,
    ).startsOn;
    return { year, from, to, yearStart, dimensions, profile };
  };

  /** Names for ids: parties, boats and courses, read once per request. */
  const labels = async () => {
    const [accounts, parties, boats, courses] = await Promise.all([
      repo.listAccounts(),
      deps.directory.listParties(),
      deps.fleet.listBoats(),
      deps.courses.listCourses(),
    ]);
    const names = new Map<string, string>([
      ...parties.map((party) => [party.id, party.displayName] as const),
      ...[...boats, ...courses].map((activity) => [activity.id, activity.name] as const),
    ]);
    return {
      accounts,
      accountById: new Map(accounts.map((account) => [account.id, account])),
      name: (key: string | null) => (key ? (names.get(key) ?? key) : null),
    };
  };

  /**
   * Journal entries with their postings. A page's are fetched 90 entries at a time (D1's parameter
   * cap); a `whole` period's, for the exports, in one read: a year is too many queries otherwise.
   */
  const journalEntries = async (filter: Parameters<BookkeepingRepo["listJournalEntries"]>[0], whole = false) => {
    const entries = await repo.listJournalEntries(filter);
    const reads: Parameters<BookkeepingRepo["listEntryPostings"]>[0][] = whole
      ? [{ from: filter.from, to: filter.to }]
      : Array.from({ length: Math.ceil(entries.length / 90) }, (_, page) =>
          entries.slice(page * 90, page * 90 + 90).map((entry) => entry.id),
        );
    const byEntry = new Map<string, JournalPostingView[]>();
    for (const read of reads) {
      for (const posting of await repo.listEntryPostings(read)) {
        byEntry.set(posting.journalEntryId, [...(byEntry.get(posting.journalEntryId) ?? []), posting]);
      }
    }
    return entries.map((entry) => ({
      ...entry,
      summary: parseJson<OperationSummary>(entry.summaryJson),
      postings: byEntry.get(entry.id) ?? [],
    }));
  };

  const trialBalance = async (filter: BooksFilter) => {
    const { year, from, to, yearStart, dimensions } = await read(filter);
    const [accounts, rows] = await Promise.all([
      repo.listAccounts(),
      repo.trialBalanceRows({ ...dimensions, from, to, yearStart }),
    ]);
    return { year, from, to, ...computeTrialBalance(accounts, rows) };
  };

  const incomeStatement = async (filter: BooksFilter) => {
    const { year, from, to, dimensions } = await read(filter);
    const [accounts, movements] = await Promise.all([
      repo.listAccounts(),
      repo.monthlyMovements({ ...dimensions, from, to }),
    ]);
    return { year, from, to, ...computeIncomeStatement(accounts, movements, monthsBetween(from, to)) };
  };

  /** As of the period's last day; the result of earlier fiscal years stays in equity. */
  const balanceSheet = async (filter: BooksFilter) => {
    const { year, to, profile, dimensions } = await read(filter);
    // Narrowed to one boat or party, the sides no longer meet: it would not be a balance sheet.
    if (Object.values(dimensions).some(Boolean)) throw new ValidationError("A balance sheet covers the whole books");
    const yearStart = fiscalYearBounds(fiscalYearOf(to, profile.fiscalYearStartMonth), profile.fiscalYearStartMonth);
    const [accounts, closing, priorYears] = await Promise.all([
      repo.listAccounts(),
      repo.sumPostings({ to }),
      repo.sumPostings({ before: yearStart.startsOn }),
    ]);
    return { year, asOf: to, ...computeBalanceSheet(accounts, closing, priorYears) };
  };

  /** Partite aperte as they stood at the end of `asOf` (today by default), by age. */
  const openItems = async (asOf?: string) => {
    authorize(actor, "bk:books:read", organization);
    const profile = await deps.profile.getProfile();
    const on = today(profile.timeZone);
    const cutoff = asOf ?? on;
    const [{ accountById, name }, items, balances] = await Promise.all([
      labels(),
      repo.listOpenItemsAsOf(cutoff),
      repo.sumPostingsByParty(cutoff),
    ]);
    const aging = computeAging(items, cutoff, on);
    return {
      ...aging,
      items: aging.items.map((item) => ({
        ...item,
        partyName: name(item.partyId) ?? item.partyId,
        controlAccountCode: accountById.get(item.controlAccountId)?.code ?? "",
      })),
      // Deposits are no open items: they are held until returned or kept.
      deposits: balances
        .filter((row) => accountById.get(row.accountId)?.subledgerKind === "deposit" && row.sumCents !== 0)
        .map((row) => ({
          partyId: row.partyId,
          partyName: name(row.partyId) ?? row.partyId,
          heldCents: -row.sumCents,
        })),
    };
  };

  return {
    trialBalance,
    incomeStatement,
    balanceSheet,
    openItems,

    /** Libro giornale, newest first, 50 entries a page. `cursor` is the last page's `nextCursor`. */
    async journal(
      filter: BooksFilter & { q?: string | undefined; cursor?: string | undefined; limit?: number | undefined },
    ) {
      const { from, to, dimensions } = await read(filter);
      const limit = Math.min(filter.limit ?? 50, 90);
      const [date, entryId] = filter.cursor?.split("~") ?? [];
      const before = date && entryId ? { entryDate: date, id: entryId } : undefined;
      const [entries, { accountById, name }] = await Promise.all([
        journalEntries({ ...dimensions, from, to, q: filter.q, before, limit }),
        labels(),
      ]);
      const last = entries.at(-1);
      return {
        from,
        to,
        entries: entries.map((entry) => ({
          id: entry.id,
          entryDate: entry.entryDate,
          number: `${entry.fiscalYear}/${entry.entryNumber}`,
          operationId: entry.operationId,
          isReversal: entry.reversesEntryId !== null,
          summary: entry.summary,
          postings: entry.postings.map((posting) => ({
            id: posting.id,
            accountCode: accountById.get(posting.accountId)?.code ?? "",
            accountName: accountById.get(posting.accountId)?.name ?? "",
            amountCents: posting.amountCents,
            fiscalNature: posting.fiscalNature,
            partyName: name(posting.partyId),
            boatName: name(posting.boatId),
            courseName: name(posting.courseId),
            externalRef: posting.externalRef,
          })),
        })),
        nextCursor: entries.length === limit && last ? `${last.entryDate}~${last.id}` : null,
      };
    },

    /** Scheda conto: the running balance of one account, with what is reconciled on cash and bank. */
    async accountRegister(code: string, filter: BooksFilter) {
      const { from, to, yearStart, dimensions } = await read(filter);
      const { accounts, name } = await labels();
      const account = accounts.find((candidate) => candidate.code === code);
      if (!account) throw new NotFoundError("Account not found");
      // Income and expenses open the fiscal year at zero, as in the trial balance.
      const since = account.type === "income" || account.type === "expense" ? yearStart : undefined;
      const [openingCents, postings] = await Promise.all([
        repo.accountBalanceBefore({ ...dimensions, accountId: account.id, before: from, since }),
        repo.accountPostings({ ...dimensions, accountId: account.id, from, to }),
      ]);
      const register = computeAccountRegister(
        openingCents,
        postings.map(({ summaryJson, fiscalYear, entryNumber, ...posting }) => ({
          ...posting,
          number: `${fiscalYear}/${entryNumber}`,
          summary: parseJson<OperationSummary>(summaryJson),
          partyName: name(posting.partyId),
        })),
      );
      return {
        from,
        to,
        account: { code: account.code, name: account.name, type: account.type, isLiquid: account.isLiquid },
        ...register,
      };
    },

    /** Ticks postings of a cash or bank account as matching the statement, or clears them. */
    async reconcile(request: { accountCode: string; postingIds: string[]; reconciled: boolean }) {
      if (actor.channel === "mcp_agent") throw new ForbiddenError("An agent may only save drafts");
      authorize(actor, "bk:reconcile", organization);
      const account = (await repo.listAccounts()).find((candidate) => candidate.code === request.accountCode);
      if (!account) throw new NotFoundError("Account not found");
      if (!account.isLiquid) throw new ValidationError("Only cash and bank accounts are reconciled");
      const count = await repo.setPostingsReconciled(account.id, request.postingIds, request.reconciled ? now() : null);
      return { accountCode: account.code, count, reconciled: request.reconciled };
    },

    /** The accountant's workbook for a fiscal year, or one of its sheets. */
    async exportWorkbook(request: { year: number; sheet?: WorkbookSheet | undefined }) {
      const { year, from, to, profile } = await read({ year: request.year });
      const wanted = (sheet: WorkbookSheet) => !request.sheet || request.sheet === sheet;
      if (request.sheet === "Registro_IVA_Minori" && !hasTag(profile, "regime-398")) {
        throw new ValidationError("This organization is not under the L. 398/1991 regime");
      }
      const builders: Record<WorkbookSheet, () => Promise<Sheet | null>> = {
        Rendiconto_Cassa: async () => rendicontoSheet(await deps.reports.rendiconto(year)),
        Prima_Nota_Cassa: async () => {
          const [{ accountById, accounts, name }, opening, movements] = await Promise.all([
            labels(),
            repo.sumPostings({ before: from }),
            repo.listCashMovements(from, to),
          ]);
          const liquid = new Set(accounts.filter((account) => account.isLiquid).map((account) => account.id));
          const openingLiquidCents = opening
            .filter((row) => liquid.has(row.accountId))
            .reduce((total, row) => total + row.sumCents, 0);
          const lines: CashMovementLine[] = movements.map((row) => ({
            entryDate: row.entryDate,
            entry: `${row.fiscalYear}/${row.entryNumber}`,
            accountCode: accountById.get(row.accountId)?.code ?? "",
            accountName: accountById.get(row.accountId)?.name ?? "",
            narration: deps.describe(parseJson<OperationSummary>(row.summaryJson)),
            party: name(row.partyId),
            externalRef: row.externalRef,
            fiscalNature: row.fiscalNature,
            amountCents: row.amountCents,
          }));
          return cashLedgerSheet(openingLiquidCents, lines);
        },
        Conto_Economico: async () => incomeStatementSheet(await incomeStatement({ year })),
        Stato_Patrimoniale: async () => balanceSheetSheet(await balanceSheet({ year })),
        Bilancio_Verifica: async () => trialBalanceSheet(await trialBalance({ year })),
        Libro_Giornale: async () => {
          const [entries, { accountById, name }] = await Promise.all([
            // shortcut: the whole year in one read, page it when a year outgrows a Worker's memory.
            journalEntries({ from, to, limit: 1_000_000, oldestFirst: true }, true),
            labels(),
          ]);
          const lines: JournalLine[] = entries.flatMap((entry) =>
            entry.postings.map((posting) => ({
              entryDate: entry.entryDate,
              entry: `${entry.fiscalYear}/${entry.entryNumber}`,
              narration: deps.describe(entry.summary),
              accountCode: accountById.get(posting.accountId)?.code ?? "",
              accountName: accountById.get(posting.accountId)?.name ?? "",
              party: name(posting.partyId),
              externalRef: posting.externalRef,
              amountCents: posting.amountCents,
            })),
          );
          return journalSheet(lines);
        },
        Partite_Aperte: async () => {
          return openItemsSheet(await openItems(to));
        },
        Registro_IVA_Minori: async () =>
          hasTag(profile, "regime-398") ? vatRegisterSheet(await deps.reports.registroIvaMinori(year)) : null,
      };
      const sheets: Sheet[] = [];
      for (const sheet of WORKBOOK_SHEETS) {
        if (!wanted(sheet)) continue;
        const built = await builders[sheet]();
        if (built) sheets.push(built);
      }
      return buildXlsx(sheets);
    },

    /** The fiscal year as a Beancount ledger: opening balances, every entry, closing assertions. */
    async exportBeancount(year: number) {
      const { from, to, profile } = await read({ year });
      const [entries, { accounts, name }, opening] = await Promise.all([
        journalEntries({ from, to, limit: 1_000_000, oldestFirst: true }, true),
        labels(),
        repo.sumPostings({ before: from }),
      ]);
      return toBeancount({
        title: `${profile.legalName} ${year}`,
        currency: profile.currency,
        from,
        to,
        accounts,
        opening,
        entries: entries.map((entry) => ({
          fiscalYear: entry.fiscalYear,
          entryNumber: entry.entryNumber,
          entryDate: entry.entryDate,
          operationId: entry.operationId,
          narration: deps.describe(entry.summary),
          postings: entry.postings.map((posting) => ({
            accountId: posting.accountId,
            amountCents: posting.amountCents,
            party: name(posting.partyId),
            externalRef: posting.externalRef,
          })),
        })),
      });
    },
  };
}
