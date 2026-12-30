import type { OrgModules, ReceiptTemplate } from "../modules/types.ts";
import type { Channel } from "../rbac.ts";

export type MoneyCents = number;
export type FiscalNature = "institutional" | "commercial" | "none";

export const PAYMENT_METHODS = ["cash", "bank_transfer", "check", "pos_card", "satispay", "stripe"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type AllocationKind = "cash_payment" | "bank_payment" | "pos_payment" | "credit_note" | "netting" | "write_off";
export type OperationStatus = "draft" | "posted" | "voided";

/** Per-organization overrides, read from `organization.metadata.bookkeeping`; behaviour follows `modules` and `tags`. */
export interface OrgBookkeepingProfile {
  tags: string[];
  legalName: string;
  legalAddress?: string;
  /** Codice Fiscale, printed on receipts. */
  taxCode?: string;
  /** Partita IVA. */
  vatNumber?: string;
  fiscalYearStartMonth: number;
  /** The jurisdiction and activity modules: which recipes and sections the organization has. */
  modules: OrgModules;
  currency: string;
  timeZone: string;
  /** Sport label printed on receipts (from the active activity module, or the organization's own). */
  sport: string;
  /** `null`: no statutory limit on a cash payment. */
  cashLimitCents: number | null;
  /** `null`: no monthly reimbursement threshold to warn about. */
  instructorMonthlyCapCents: number | null;
  /** `null`: no annual ceiling on commercial proceeds. */
  commercialCeilingCents: number | null;
  /** Optional bank transfer instructions shown to members for paying dues. */
  bankTransfer?: { iban?: string; accountHolder?: string; bankName?: string };
  /** Optional links to the club statute and GDPR privacy notice shown on the join form. */
  legalDocs?: { statuteUrl?: string; privacyPolicyUrl?: string; privacyNoticeVersion?: string };
  receipt: ReceiptTemplate;
}

export const hasTag = (profile: OrgBookkeepingProfile, tag: string) => profile.tags.includes(tag);

// ── Rows. JSON columns travel as strings; the shapes below (`CategorySplit`, …) are what they hold. ──

export interface Account {
  id: string;
  code: string;
  name: string;
  type: "asset" | "liability" | "equity" | "income" | "expense";
  subledgerKind: "none" | "ar" | "ap" | "deposit";
  defaultFiscalNature: FiscalNature | "mixed";
  reportGroup: string;
  isLiquid: boolean;
  active: boolean;
  parentCode: string | null;
  beancountName: string | null;
}

/** A price: see `bk_prices`. In force from `validFrom` up to the day before `retiredOn`. */
export interface PriceRow {
  id: string;
  code: string;
  name: string;
  grossAmountCents: MoneyCents;
  validFrom: string;
  retiredOn: string | null;
  tagsJson: string;
  conditionsJson: string;
  defaultAccountCode: string;
  payableAccountCode: string | null;
  commercialAccountCode: string | null;
  commercialVatRateBps: number;
  splitsJson: string | null;
}
/**
 * The part of a price that is owed to someone else, named by id, or by code where the seed wrote it
 * (`UISP`). Its account says how it is booked: on a liability it is collected on their behalf and is
 * never income (a federation's part of a card); on an expense it is a cost of ours, and the whole
 * price is income (a partner school's part of a course). What the club keeps is never stored.
 */
export type PriceShare = { accountCode: string; amountCents: MoneyCents } & (
  | { partyId: string }
  | { partyCode: string }
);

export interface OperationRow {
  id: string;
  recipeId: string;
  recipeVersion: number;
  idempotencyKey: string;
  status: OperationStatus;
  occurredOn: string;
  inputPayloadJson: string;
  payloadHash: string;
  priceSnapshotJson: string;
  paymentMetaJson: string | null;
  summaryJson: string;
  channel: Channel;
  createdByUserId: string;
  createdAt: number;
  postedByUserId: string | null;
  postedAt: number | null;
  voidedByUserId: string | null;
  voidedAt: number | null;
  voidReason: string | null;
  journalEntryId: string | null;
  reversalEntryId: string | null;
}

interface JournalEntryRow {
  id: string;
  fiscalYear: number;
  entryDate: string;
  narration: string;
}

export interface PostingRow {
  id: string;
  accountId: string;
  /** Signed: > 0 debit, < 0 credit. */
  amountCents: MoneyCents;
  /** Index of the primitive that emitted it; the postings of one step always balance. */
  stepIndex: number;
  partyId: string | null;
  fiscalNature: FiscalNature;
  boatId: string | null;
  courseId: string | null;
  externalRef: string | null;
}

/** One income / expense / pass-through leg behind an open item: how a later payment is categorised. */
export type CategorySplit = {
  accountId: string;
  fiscalNature: FiscalNature;
  boatId?: string;
  courseId?: string;
  amountCents: MoneyCents;
};

type InvoiceStatus = "not_required" | "pending" | "issued";

export interface OpenItemRow {
  id: string;
  direction: "receivable" | "payable";
  partyId: string;
  controlAccountId: string;
  sourcePostingId: string;
  itemDate: string;
  dueDate: string | null;
  description: string;
  originalAmountCents: MoneyCents;
  categorySplitsJson: string;
  invoiceStatus?: InvoiceStatus;
  invoiceNumber?: string | null;
  invoicedAt?: number | null;
}

export interface AllocationRow {
  id: string;
  openItemId: string;
  settlementOperationId: string;
  settlementPostingId: string;
  allocationDate: string;
  kind: AllocationKind;
  amountCents: MoneyCents;
}

export type ReceiptLine = { description: string; amountCents: MoneyCents };

export interface ReceiptRow {
  id: string;
  receiptYear: number;
  issueDate: string;
  beneficiaryPartyId: string;
  payerName: string;
  payerTaxCode: string | null;
  paymentMethod: string;
  totalCents: MoneyCents;
  linesJson: string;
  legalNotesJson: string;
  /** Who issued it, as they were then; null when they had no tax code yet, or on receipts from before it was kept. */
  issuerJson: string | null;
}

export interface OutingGrant {
  bucket: string;
  count: number;
  faceValueCents: MoneyCents | null;
}

/** What an operation asks the directory to record (and to void again if the operation is voided). */
export type DomainEffect =
  | {
      type: "membership";
      id: string;
      partyId: string;
      seasonYear: number;
      cardType: string;
      validFrom: string;
      validTo: string;
      graceUntil: string;
      status: "pending_payment" | "active";
      federationStatus: "not_applicable" | "to_issue" | "issued";
    }
  | {
      type: "issue_card";
      membershipId: string;
      externalCardNumber: string;
      issuedAt: number;
    }
  | {
      type: "enrollment";
      id: string;
      partyId: string;
      courseId: string;
      variant?: string | null;
      priceCents?: number | null;
      /** Granted once per (party, course, bucket): enrolling a second half adds none. */
      outingGrants: OutingGrant[];
    }
  | {
      type: "cancel_enrollment";
      enrollmentId: string;
      partyId: string;
    }
  | {
      type: "outing_credit_adjustment";
      /** Unused ones taken back, or used ones charged for instead. */
      kind: "revoke" | "charge";
      partyId: string;
      courseId: string | null;
      enrollmentId: string | null;
      bucket: string;
      count: number;
    }
  | {
      type: "boat_log";
      id: string;
      boatId: string;
      date: string;
      instructorPartyId: string;
      activityType: "course" | "maintenance" | "project" | "charter";
      courseId: string | null;
      participantPartyIds: string[];
      parkedPartyIds: string[];
      /** Outings consumed from typed credit buckets (one `-1` row per entry). */
      creditUses: { partyId: string; bucket: string }[];
      notes: string;
    };

/** Everything one posted operation writes, with ids already assigned: the repository runs it as one batch. */
export interface CommitPlan {
  operation: OperationRow;
  /** The operation already exists as a draft: promote it instead of inserting it. */
  promoteDraft: boolean;
  /** Null for non-financial adjustments (`allowNoPostings`) with zero postings. */
  entry: JournalEntryRow | null;
  postings: PostingRow[];
  openItems: OpenItemRow[];
  allocations: AllocationRow[];
  receipt: ReceiptRow | null;
  effects: DomainEffect[];
}

/** The mirrored entry that voids an operation; the repository also voids whatever the operation created. */
export interface VoidPlan {
  operationId: string;
  voidedByUserId: string;
  voidedAt: number;
  voidReason: string;
  /** Null when voiding an operation that posted no journal entry. */
  entry: (JournalEntryRow & { reversesEntryId: string }) | null;
  postings: PostingRow[];
}

// ── Read views ──

export interface PostingView extends Omit<PostingRow, "externalRef"> {
  journalEntryId: string;
  operationId: string;
  entryDate: string;
}

export interface OpenItemView extends OpenItemRow {
  sourceOperationId: string;
  status: "open" | "partial" | "settled" | "written_off" | "voided";
  allocatedCents: MoneyCents;
}

export interface AllocationView extends AllocationRow {
  direction: "receivable" | "payable";
  partyId: string;
  controlAccountId: string;
  categorySplitsJson: string;
}

/** The date (`YYYY-MM-DD`) in a given IANA time zone. */
export const todayInTimeZone = (timeZone: string, now: number = Date.now()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(now));

/** Language-neutral facts about an operation; `@capp/i18n` renders the confirmation sentence from them. */
export type OperationSummary = { recipeId: string; values: Record<string, string | number | boolean> };

export const parseJson = <T>(json: string): T => JSON.parse(json) as T;

/** `2026-03-15` → the fiscal year it falls in, named after the calendar year that year starts in. */
export function fiscalYearOf(date: string, startMonth: number): number {
  const year = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= startMonth ? year : year - 1;
}

/** First and last day of a fiscal year. */
export function fiscalYearBounds(fiscalYear: number, startMonth: number) {
  const startsOn = `${fiscalYear}-${String(startMonth).padStart(2, "0")}-01`;
  // Day 0 of the next start month is the last day of the month before it.
  const end = new Date(Date.UTC(fiscalYear + 1, startMonth - 1, 0));
  return { startsOn, endsOn: end.toISOString().slice(0, 10) };
}
