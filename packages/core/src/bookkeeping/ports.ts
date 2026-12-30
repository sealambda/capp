import type {
  Account,
  AllocationRow,
  AllocationView,
  CommitPlan,
  OpenItemView,
  OperationRow,
  OperationStatus,
  OrgBookkeepingProfile,
  OutingGrant,
  PostingView,
  PriceRow,
  ReceiptRow,
  VoidPlan,
} from "./types.ts";

// What the ledger needs from the outside. Bookkeeping never owns people, boats or courses and
// never sees their tables: it reads each through its own port (`PartyDirectoryPort`, `FleetPort`,
// `CoursesPort`), so the directory, the fleet and the courses can grow without touching the ledger.

export interface PartyRef {
  id: string;
  userId: string | null;
  code?: string | null;
  kind: "person" | "organization";
  displayName: string;
  taxCode: string | null;
  birthYear: number | null;
  /** e.g. `["member", "instructor", "supplier", "federation"]` */
  tags: string[];
}

export interface PartyFiscalContext {
  party: PartyRef;
  /** An active membership covers the date asked about. */
  isActiveMember: boolean;
  isInstructor: boolean;
  pricingRole: "instructor" | "member" | "non_member";
}

export type PartyCandidate = PartyRef & { isActiveMember: boolean; lastActivityDate: string | null };

export interface PartyDirectoryPort {
  getPartyById(partyId: string): Promise<PartyRef | null>;
  getPartyByUserId(userId: string): Promise<PartyRef | null>;
  /** Well-known counterparties, e.g. `"UISP"`, `"FIV"`. */
  getPartyByCode(code: string): Promise<PartyRef | null>;
  getPartyFiscalContext(partyId: string, onDate: string): Promise<PartyFiscalContext | null>;
  searchParties(params: {
    query: string;
    filterTag?: string;
    /** The date `isActiveMember` is evaluated on. */
    activeMemberOn: string;
    limit?: number;
  }): Promise<PartyCandidate[]>;
  /** A paid or unpaid card for that season, or one of another season that ends the same day (`validTo`). */
  hasMembership(partyId: string, seasonYear: number, cardType?: string, validTo?: string): Promise<boolean>;
}

/** A boat or a course as the ledger knows it: something to tag a posting with, and its name. */
export interface ActivityRef {
  id: string;
  code: string;
  name: string;
}

/** `active`: still offered in forms. A retired boat keeps its name in the books. */
export interface FleetPort {
  getBoat(boatId: string): Promise<ActivityRef | null>;
  listBoats(): Promise<(ActivityRef & { active: boolean })[]>;
}

/** One tenant-configured sub-option of a course template (e.g. a level, discipline, or licence track). */
export interface CourseVariant {
  code: string;
  name: string;
  priceCode: string | null;
}

/** A course instance (or school/group project) as the ledger knows it. */
export interface CourseRef extends ActivityRef {
  kind: "course" | "project";
  beneficiaryPartyId: string | null;
  startDate: string | null;
  templateId: string | null;
  defaultPriceCode: string | null;
  defaultPriceCents: number | null;
  defaultAccountCode: string | null;
  variants: CourseVariant[];
  /** Legacy sum kept synced with `outingGrants`. */
  includedOutings: number;
  /** Outing credit bundles granted once per person when enrolling. */
  outingGrants: OutingGrant[];
}

interface OutingCreditGrantView {
  courseId: string | null;
  courseName: string | null;
  enrollmentId: string | null;
  granted: number;
  used: number;
  revoked: number;
  remaining: number;
  unitValueCents: number | null;
}

export interface OutingBucketBalance {
  bucket: string;
  granted: number;
  used: number;
  revoked: number;
  remaining: number;
  grants: OutingCreditGrantView[];
}

interface CourseEnrollment {
  id: string;
  courseId: string;
  courseName: string;
  startDate: string | null;
  variant: string | null;
  variantName: string | null;
  priceCents: number | null;
  /** The operation that charged it; none yet for a place kept on the roster. */
  sourceOperationId: string | null;
}

export interface CoursesPort {
  getCourse(courseId: string): Promise<CourseRef | null>;
  listCourses(): Promise<(CourseRef & { active: boolean })[]>;
  /** The courses a party is enrolled in: one row per charge, so two for a course paid in two halves. */
  listEnrollments(partyId: string): Promise<CourseEnrollment[]>;
  /** Outings paid for in advance and not used yet, by party id; whoever never had any is left out. */
  outingsLeft(partyIds: string[]): Promise<Record<string, number>>;
  /** Typed outing credit balances per party id. */
  outingBalances(partyIds: string[]): Promise<Record<string, OutingBucketBalance[]>>;
}

/** The dimensions every books view can be narrowed by. */
export interface BooksDimensions {
  fiscalNature?: "institutional" | "commercial" | undefined;
  boatId?: string | undefined;
  courseId?: string | undefined;
  partyId?: string | undefined;
}

interface JournalEntryView {
  id: string;
  fiscalYear: number;
  entryNumber: number;
  entryDate: string;
  reversesEntryId: string | null;
  operationId: string;
  summaryJson: string;
}

export interface JournalPostingView {
  id: string;
  journalEntryId: string;
  accountId: string;
  amountCents: number;
  partyId: string | null;
  fiscalNature: string;
  boatId: string | null;
  courseId: string | null;
  externalRef: string | null;
}

export interface OrgProfilePort {
  getProfile(): Promise<OrgBookkeepingProfile>;
}

export interface OperationFilter {
  status?: OperationStatus | undefined;
  recipeId?: string | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  partyId?: string | undefined;
  createdByUserId?: string | undefined;
  before?: { occurredOn: string; id: string } | undefined;
  limit?: number | undefined;
}

/** Tenant-scoped ledger storage. The two writers are atomic: all of a plan lands, or none of it. */
export interface BookkeepingRepo {
  listAccounts(): Promise<Account[]>;
  /** Every price, retired ones included; with `onDate`, only those in force that day. */
  listPrices(onDate?: string): Promise<PriceRow[]>;
  findPrice(code: string): Promise<PriceRow | undefined>;
  /** In one batch: adds `price` and, with `retire`, retires that price from the new one's start. */
  insertPrice(price: PriceRow, retire?: string): Promise<void>;
  updatePrice(
    code: string,
    patch: Partial<
      Pick<
        PriceRow,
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
  ): Promise<void>;
  deletePrice(code: string): Promise<boolean>;
  getUserPreferences(userId: string): Promise<string[] | null>;
  saveUserPreferences(userId: string, pinnedRecipes: string[] | null): Promise<string[] | null>;
  findOperation(by: { id: string } | { idempotencyKey: string }): Promise<OperationRow | undefined>;
  listOperations(filter: OperationFilter): Promise<OperationRow[]>;
  insertDraft(operation: OperationRow): Promise<void>;
  /** `false` when there was no such draft. */
  deleteDraft(id: string): Promise<boolean>;
  commitPlan(plan: CommitPlan): Promise<void>;
  voidOperation(plan: VoidPlan): Promise<void>;
  /** Allocations only, no journal entry: applies existing credit to open charges. */
  applyAllocations(allocations: AllocationRow[]): Promise<void>;
  /** Postings of posted entries; `activeOnly` leaves out voided operations and their reversals. */
  listPostings(filter: {
    partyId?: string;
    journalEntryId?: string;
    from?: string;
    to?: string;
    activeOnly?: boolean;
  }): Promise<(PostingView & { externalRef: string | null })[]>;
  /** Every party's ledger balance per account. */
  /** Every party's balance on every account, up to `to` (inclusive) if given. */
  sumPostingsByParty(to?: string): Promise<{ partyId: string; accountId: string; sumCents: number }[]>;
  /** Ledger balance per account, optionally before / up to a date or for one party or boat. */
  sumPostings(filter: {
    before?: string;
    to?: string;
    partyId?: string;
    boatId?: string;
  }): Promise<{ accountId: string; sumCents: number }[]>;
  // ── The books: grouped reads over posted entries, narrowed by the dimensions given ──
  trialBalanceRows(
    filter: BooksDimensions & { from: string; to: string; yearStart: string },
  ): Promise<
    { accountId: string; priorCents: number; openingCents: number; debitCents: number; creditCents: number }[]
  >;
  monthlyMovements(
    filter: BooksDimensions & { from: string; to: string },
  ): Promise<{ accountId: string; fiscalNature: string; month: string; amountCents: number }[]>;
  /** Newest first, or oldest first by entry number; keyset-paginated with `before`. */
  listJournalEntries(
    filter: BooksDimensions & {
      from: string;
      to: string;
      q?: string | undefined;
      before?: { entryDate: string; id: string } | undefined;
      limit: number;
      oldestFirst?: boolean;
    },
  ): Promise<JournalEntryView[]>;
  /** The postings of the entries named, or of every posted entry dated within a period. */
  listEntryPostings(of: string[] | { from: string; to: string }): Promise<JournalPostingView[]>;
  accountPostings(filter: BooksDimensions & { accountId: string; from: string; to: string }): Promise<
    {
      id: string;
      entryDate: string;
      fiscalYear: number;
      entryNumber: number;
      operationId: string;
      summaryJson: string;
      amountCents: number;
      partyId: string | null;
      externalRef: string | null;
      reconciledAt: number | null;
    }[]
  >;
  accountBalanceBefore(
    filter: BooksDimensions & { accountId: string; before: string; since?: string | undefined },
  ): Promise<number>;
  /** Returns how many postings changed: ids of another account's postings change nothing. */
  setPostingsReconciled(accountId: string, postingIds: string[], reconciledAt: number | null): Promise<number>;
  /** Never voided items; settled ones only with `includeSettled`. Oldest first. */
  listOpenItems(filter: {
    partyIds?: string[];
    direction?: "receivable" | "payable";
    includeSettled?: boolean;
  }): Promise<OpenItemView[]>;
  /** Open items as they stood at the end of `asOf`, with what was allocated by then. */
  listOpenItemsAsOf(asOf: string): Promise<OpenItemView[]>;
  /** Records an external invoice number on a non-voided receivable open item. */
  setOpenItemInvoice(openItemId: string, invoice: { invoiceNumber: string; invoicedAt: number }): Promise<boolean>;
  /** Receivable open items awaiting an external invoice number. */
  listPendingInvoices(): Promise<OpenItemView[]>;
  /** Chronological postings on liquid accounts for the Prima Nota cash export. */
  listCashMovements(
    from: string,
    to: string,
  ): Promise<
    {
      id: string;
      entryDate: string;
      fiscalYear: number;
      entryNumber: number;
      operationId: string;
      summaryJson: string;
      accountId: string;
      amountCents: number;
      partyId: string | null;
      fiscalNature: string;
      externalRef: string | null;
    }[]
  >;
  /** Active allocations, with the open item each one settles. */
  listAllocations(filter: {
    from?: string;
    to?: string;
    partyId?: string;
    settlementOperationId?: string;
  }): Promise<AllocationView[]>;
  listPeriods(): Promise<{ fiscalYear: number; startsOn: string; endsOn: string; status: "open" | "closed" }[]>;
  closePeriod(period: {
    fiscalYear: number;
    startsOn: string;
    endsOn: string;
    closedAt: number;
    closedByUserId: string;
  }): Promise<void>;
  findReceipt(by: { id: string } | { operationId: string }): Promise<StoredReceipt | undefined>;
}

export interface StoredReceipt extends ReceiptRow {
  operationId: string;
  formattedNumber: string;
  status: "issued" | "voided";
  voidReason: string | null;
}
