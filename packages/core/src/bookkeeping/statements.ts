import { IT_IVA_MINORI_CATEGORY } from "../modules/jurisdictions/it-asd.ts";
import { ACCOUNT, KIND_BY_LIQUID_ACCOUNT } from "./primitives.ts";
import {
  type Account,
  type AllocationKind,
  type AllocationView,
  type CategorySplit,
  type FiscalNature,
  type MoneyCents,
  type OpenItemView,
  type PostingView,
  parseJson,
} from "./types.ts";

// Statements and fiscal reports, derived from ledger rows. Pure functions: the service loads
// the rows, these do the arithmetic, and the tests can feed them by hand.

const CASH_KINDS: readonly AllocationKind[] = ["cash_payment", "bank_payment", "pos_payment"];
const byId = (accounts: Account[]) => new Map(accounts.map((account) => [account.id, account]));
const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);
const openCents = (item: OpenItemView) => item.originalAmountCents - item.allocatedCents;

/** Splits `amount` in proportion to `weights` so the parts add up exactly (largest remainder). */
export function allocateProportional(amount: MoneyCents, weights: number[]): MoneyCents[] {
  const totalWeight = sum(weights);
  if (totalWeight === 0) return weights.map(() => 0);
  const exact = weights.map((weight) => (amount * weight) / totalWeight);
  const parts = exact.map(Math.floor);
  const byRemainder = exact.map((value, index) => ({ index, remainder: value - Math.floor(value) }));
  byRemainder.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const spare = amount - sum(parts);
  for (const { index } of byRemainder.slice(0, spare)) parts[index] = (parts[index] ?? 0) + 1;
  return parts;
}

type Ledger = { accounts: Account[]; postings: PostingView[] };

/**
 * Money a party has paid in (or been credited) that settles nothing yet, oldest first, with how
 * much of each is left. A credit is a receivables posting with a negative amount; allocations
 * and refunds (receivables debits that are not a charge) use it up.
 */
export function creditSources(input: Ledger & { openItems: OpenItemView[]; allocations: AllocationView[] }) {
  const accounts = byId(input.accounts);
  const isReceivable = (posting: PostingView) => accounts.get(posting.accountId)?.subledgerKind === "ar";
  const charges = new Set(input.openItems.map((item) => item.sourcePostingId));
  const allocated = new Map<string, MoneyCents>();
  for (const allocation of input.allocations) {
    allocated.set(
      allocation.settlementPostingId,
      (allocated.get(allocation.settlementPostingId) ?? 0) + allocation.amountCents,
    );
  }
  const sources = input.postings
    .filter((posting) => isReceivable(posting) && posting.amountCents < 0)
    .map((posting) => {
      // The step that credited the receivable also debited a liquid account, unless no money moved.
      const paidInto = input.postings.find(
        (other) =>
          other.journalEntryId === posting.journalEntryId &&
          other.stepIndex === posting.stepIndex &&
          other.amountCents > 0 &&
          accounts.get(other.accountId)?.isLiquid,
      );
      const liquidCode = paidInto ? accounts.get(paidInto.accountId)?.code : undefined;
      return {
        postingId: posting.id,
        operationId: posting.operationId,
        entryDate: posting.entryDate,
        kind: (liquidCode && KIND_BY_LIQUID_ACCOUNT[liquidCode]) || ("credit_note" as AllocationKind),
        remainingCents: -posting.amountCents - (allocated.get(posting.id) ?? 0),
      };
    })
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.postingId.localeCompare(b.postingId));

  // A refund hands credit back without saying which: take it from the oldest first.
  let refunded = sum(
    input.postings
      .filter((posting) => isReceivable(posting) && posting.amountCents > 0 && !charges.has(posting.id))
      .map((posting) => posting.amountCents),
  );
  for (const source of sources) {
    const taken = Math.min(refunded, source.remainingCents);
    source.remainingCents -= taken;
    refunded -= taken;
  }
  return sources.filter((source) => source.remainingCents > 0);
}

type PartyLedger = Ledger & { openItems: OpenItemView[]; allocations: AllocationView[] };

/**
 * A party's position from its ledger balance per account code. `openInstitutionalCents`, what is
 * open on its membership charges, bounds what an instructor's reimbursements can net.
 */
export function summarizeBalances(
  accounts: Account[],
  balances: ReadonlyMap<string, MoneyCents>,
  openInstitutionalCents: MoneyCents,
) {
  const subledger = (kind: Account["subledgerKind"], nature?: Account["defaultFiscalNature"]) =>
    accounts.filter((account) => account.subledgerKind === kind && (!nature || account.defaultFiscalNature === nature));
  const balanceOf = (list: Account[]) => sum(list.map((account) => balances.get(account.code) ?? 0));
  // Liabilities carry credit balances: what the organization owes reads positive.
  const payableByAccount: Record<string, MoneyCents> = Object.fromEntries(
    subledger("ap").map((account) => [account.code, 0 - (balances.get(account.code) ?? 0)]),
  );
  const receivableDueCents = balanceOf(subledger("ar"));
  const payableDueCents = sum(Object.values(payableByAccount));
  const instructorsOwed = payableByAccount[ACCOUNT.payablesInstructors] ?? 0;
  return {
    receivableDueCents,
    receivableInstitutionalCents: balanceOf(subledger("ar", "institutional")),
    receivableCommercialCents: balanceOf(subledger("ar", "commercial")),
    payableDueCents,
    payableByAccount,
    // Deposits are held on trust: shown beside the balance, never netted against it.
    depositsHeldCents: 0 - balanceOf(subledger("deposit")),
    /** > 0: the party owes the organization; < 0: the organization owes the party. */
    netPositionCents: receivableDueCents - payableDueCents,
    /** How much of an instructor's reimbursements can settle their membership charges without money moving. */
    nettableInstructorCents: Math.max(0, Math.min(openInstitutionalCents, instructorsOwed)),
  };
}

/**
 * Everything between the organization and one party, whatever roles it plays: what it owes
 * (receivables), what it is owed (payables), the deposits held for it. `postings` are the party's
 * own, from operations that were not voided; `openItems` are all of its items, settled ones
 * included. `month` (`YYYY-MM`) is the month the instructor cap meter shows.
 * Invariant (tested): every balance equals the party's ledger balance on its accounts.
 */
export function computePartyStatement(
  input: PartyLedger & { month: string; isInstructor: boolean; monthlyCapCents: number | null },
) {
  const accounts = byId(input.accounts);
  const balances = new Map<string, MoneyCents>();
  for (const posting of input.postings) {
    const code = accounts.get(posting.accountId)?.code ?? "";
    balances.set(code, (balances.get(code) ?? 0) + posting.amountCents);
  }
  const detail = (item: OpenItemView) => ({
    id: item.id,
    controlAccountCode: accounts.get(item.controlAccountId)?.code ?? "",
    itemDate: item.itemDate,
    dueDate: item.dueDate,
    description: item.description,
    originalAmountCents: item.originalAmountCents,
    openCents: openCents(item),
  });
  const open = (direction: OpenItemView["direction"]) =>
    input.openItems.filter((item) => item.direction === direction && openCents(item) > 0).map(detail);
  const receivables = open("receivable");
  const payables = open("payable");
  const deposits = input.postings.filter((posting) => accounts.get(posting.accountId)?.subledgerKind === "deposit");
  const depositsByBoat = new Map<string | null, MoneyCents>();
  for (const posting of deposits) {
    depositsByBoat.set(posting.boatId ?? null, (depositsByBoat.get(posting.boatId ?? null) ?? 0) - posting.amountCents);
  }

  const summary = summarizeBalances(
    input.accounts,
    balances,
    sum(
      receivables
        .filter((item) => item.controlAccountCode === ACCOUNT.receivablesInstitutional)
        .map((item) => item.openCents),
    ),
  );
  return {
    summary,
    receivables: {
      openItems: receivables,
      unallocatedCreditCents: sum(creditSources(input).map((source) => source.remainingCents)),
    },
    payables: { openItems: payables },
    deposits: [...depositsByBoat]
      .filter(([, heldCents]) => heldCents !== 0)
      .map(([boatId, heldCents]) => ({ boatId, heldCents })),
    instructor:
      input.isInstructor || summary.payableByAccount[ACCOUNT.payablesInstructors]
        ? instructorReimbursements(input, input.month, input.monthlyCapCents)
        : null,
  };
}

/**
 * What an instructor is owed (2010 only), by month and boat, and the monthly cap meter.
 * Settlements count gross — paid out or netted — towards the cap.
 */
function instructorReimbursements(input: PartyLedger, month: string, monthlyCapCents: number | null) {
  const control = input.accounts.find((account) => account.code === ACCOUNT.payablesInstructors)?.id;
  const open = input.openItems.filter((item) => item.controlAccountId === control && openCents(item) > 0);
  const groups = new Map<string, { month: string; boatId: string | null; openCents: MoneyCents; count: number }>();
  for (const item of open) {
    const boatId = parseJson<CategorySplit[]>(item.categorySplitsJson)[0]?.boatId ?? null;
    const itemMonth = item.itemDate.slice(0, 7);
    const group = groups.get(`${itemMonth}:${boatId}`) ?? { month: itemMonth, boatId, openCents: 0, count: 0 };
    group.openCents += openCents(item);
    group.count += 1;
    groups.set(`${itemMonth}:${boatId}`, group);
  }
  const settled = input.allocations.filter(
    (allocation) => allocation.controlAccountId === control && allocation.kind !== "write_off",
  );
  const settledIn = (prefix: string) =>
    sum(settled.filter((row) => row.allocationDate.startsWith(prefix)).map((row) => row.amountCents));
  const monthSettledGrossCents = settledIn(month);
  return {
    groups: [...groups.values()],
    openTotalCents: sum(open.map(openCents)),
    month,
    monthSettledGrossCents,
    ytdSettledGrossCents: settledIn(month.slice(0, 4)),
    monthlyCapCents,
    capExceeded: monthlyCapCents !== null && monthSettledGrossCents > monthlyCapCents,
  };
}

/** One line of a rendiconto: an account, or one of the balancing lines cash accounting needs. */
export type RendicontoRow = {
  kind: "account" | "advances" | "refunds" | "deposits" | "payables";
  accountCode: string;
  accountName: string;
  group: string;
  institutionalCents: MoneyCents;
  commercialCents: MoneyCents;
  otherCents: MoneyCents;
  totalCents: MoneyCents;
};

function rendicontoRows() {
  const rows = new Map<string, RendicontoRow>();
  return {
    add(kind: RendicontoRow["kind"], account: Account, nature: FiscalNature, cents: MoneyCents) {
      if (cents === 0) return;
      const key = `${kind}:${account.code}`;
      const row = rows.get(key) ?? {
        kind,
        accountCode: account.code,
        accountName: account.name,
        group: account.reportGroup,
        institutionalCents: 0,
        commercialCents: 0,
        otherCents: 0,
        totalCents: 0,
      };
      row[
        nature === "institutional" ? "institutionalCents" : nature === "commercial" ? "commercialCents" : "otherCents"
      ] += cents;
      row.totalCents += cents;
      rows.set(key, row);
    },
    list: () =>
      [...rows.values()]
        // A deposit taken and returned in the same period nets to nothing: no line.
        .filter((row) => row.institutionalCents !== 0 || row.commercialCents !== 0 || row.otherCents !== 0)
        .sort((a, b) => a.accountCode.localeCompare(b.accountCode) || a.kind.localeCompare(b.kind)),
  };
}

const totalOf = (rows: RendicontoRow[]) => sum(rows.map((row) => row.totalCents));

/**
 * Rendiconto per cassa: what actually came in and went out between two dates, by category.
 *
 * `postings` are those of non-voided operations dated in the period; `allocations` the active
 * ones dated in it. Money is attributed where it moves — each step is a balanced group, so the
 * non-liquid legs of a step that touches a liquid account say what the cash was for:
 * - receivables: the payment is spread over the income behind the items it settles, in
 *   proportion (`allocateProportional`); what settles nothing yet is an advance, and applying
 *   an old advance later moves it from "advances" to income without any new cash;
 * - payables: likewise over the expenses behind them; what settles no item — the federations'
 *   share of membership cards being forwarded — shows as the payable itself;
 * - anything else — an expense paid on the spot, a fee, a deposit, a refund — is itself.
 * Keeping a deposit reclassifies it from deposits to income, with no cash.
 *
 * Hard tie-out (tested): inflows − outflows = closing − opening balance of the liquid accounts.
 */
export function computeCashBasisRendiconto(
  input: Ledger & { allocations: AllocationView[]; openingLiquidCents: MoneyCents; closingLiquidCents: MoneyCents },
) {
  const accounts = byId(input.accounts);
  const inflows = rendicontoRows();
  const outflows = rendicontoRows();
  /** Cash that moved through each receivable / payable account, to be explained by allocations. */
  const received = new Map<string, MoneyCents>();
  const paid = new Map<string, MoneyCents>();
  const bump = (map: Map<string, MoneyCents>, key: string, cents: MoneyCents) =>
    map.set(key, (map.get(key) ?? 0) + cents);

  const steps = new Map<string, PostingView[]>();
  for (const posting of input.postings) {
    const key = `${posting.journalEntryId}:${posting.stepIndex}`;
    steps.set(key, [...(steps.get(key) ?? []), posting]);
  }
  for (const legs of steps.values()) {
    const kindOf = (posting: PostingView) => accounts.get(posting.accountId);
    const movesCash = legs.some((posting) => kindOf(posting)?.isLiquid);
    const movesDeposit = legs.some((posting) => kindOf(posting)?.subledgerKind === "deposit");
    if (!movesCash && !movesDeposit) continue;
    for (const posting of legs) {
      const account = kindOf(posting);
      if (!account || account.isLiquid) continue;
      // A credit on the other side of cash is money in; a debit is money out.
      const cashIn = -posting.amountCents;
      if (account.subledgerKind === "ar") {
        if (cashIn > 0) bump(received, account.id, cashIn);
        else outflows.add("refunds", account, "none", -cashIn);
      } else if (account.subledgerKind === "ap") bump(paid, account.id, -cashIn);
      else if (account.subledgerKind === "deposit") inflows.add("deposits", account, "none", cashIn);
      else if (cashIn > 0) inflows.add("account", account, posting.fiscalNature, cashIn);
      else outflows.add("account", account, posting.fiscalNature, -cashIn);
    }
  }

  for (const allocation of input.allocations) {
    if (!CASH_KINDS.includes(allocation.kind)) continue;
    const incoming = allocation.direction === "receivable";
    const splits = parseJson<CategorySplit[]>(allocation.categorySplitsJson);
    const parts = allocateProportional(
      allocation.amountCents,
      splits.map((split) => split.amountCents),
    );
    splits.forEach((split, index) => {
      const account = accounts.get(split.accountId);
      if (account) (incoming ? inflows : outflows).add("account", account, split.fiscalNature, parts[index] ?? 0);
    });
    bump(incoming ? received : paid, allocation.controlAccountId, -allocation.amountCents);
  }
  // What allocations did not explain: money received (or paid) ahead of the items it will settle.
  for (const [accountId, cents] of received) {
    const account = accounts.get(accountId);
    if (account) inflows.add("advances", account, "none", cents);
  }
  for (const [accountId, cents] of paid) {
    const account = accounts.get(accountId);
    if (account) outflows.add("payables", account, "none", cents);
  }

  const totalInflowsCents = totalOf(inflows.list());
  const totalOutflowsCents = totalOf(outflows.list());
  return {
    mode: "cash" as const,
    inflows: inflows.list(),
    outflows: outflows.list(),
    totalInflowsCents,
    totalOutflowsCents,
    netCents: totalInflowsCents - totalOutflowsCents,
    tieOut: {
      openingLiquidCents: input.openingLiquidCents,
      closingLiquidCents: input.closingLiquidCents,
      ok: totalInflowsCents - totalOutflowsCents === input.closingLiquidCents - input.openingLiquidCents,
    },
  };
}

/** Rendiconto per competenza: income earned and expenses incurred in the period, paid or not. */
export function computeAccrualRendiconto(input: Ledger) {
  const accounts = byId(input.accounts);
  const inflows = rendicontoRows();
  const outflows = rendicontoRows();
  for (const posting of input.postings) {
    const account = accounts.get(posting.accountId);
    if (account?.type === "income") inflows.add("account", account, posting.fiscalNature, -posting.amountCents);
    else if (account?.type === "expense") outflows.add("account", account, posting.fiscalNature, posting.amountCents);
  }
  const totalInflowsCents = totalOf(inflows.list());
  const totalOutflowsCents = totalOf(outflows.list());
  return {
    mode: "accrual" as const,
    inflows: inflows.list(),
    outflows: outflows.list(),
    totalInflowsCents,
    totalOutflowsCents,
    netCents: totalInflowsCents - totalOutflowsCents,
    tieOut: null,
  };
}

/**
 * Registro IVA minori (L. 398/1991): commercial takings per month and quarter. Half of the VAT
 * collected is owed; 3% of commercial proceeds is the flat taxable base for IRES.
 * `postings` are those of non-voided operations dated in the calendar `year`.
 */
export function computeRegistroIvaMinori(input: Ledger & { year: number; ceilingCents: number | null }) {
  const accounts = byId(input.accounts);
  const period = (label: string) => ({ label, imponibileCents: 0, ivaIncassataCents: 0, ivaDovutaForfaitCents: 0 });
  const months = Array.from({ length: 12 }, (_, index) =>
    period(`${input.year}-${String(index + 1).padStart(2, "0")}`),
  );
  const quarters = Array.from({ length: 4 }, (_, index) => period(`${input.year}-Q${index + 1}`));
  for (const posting of input.postings) {
    const account = accounts.get(posting.accountId);
    const category = account ? IT_IVA_MINORI_CATEGORY[account.code] : undefined;
    const month = Number(posting.entryDate.slice(5, 7)) - 1;
    const field = category === "imponibile" ? "imponibileCents" : category === "iva" ? "ivaIncassataCents" : null;
    if (!field || !posting.entryDate.startsWith(`${input.year}-`)) continue;
    for (const target of [months[month], quarters[Math.floor(month / 3)]]) {
      if (target) target[field] -= posting.amountCents;
    }
  }
  for (const target of [...months, ...quarters]) {
    target.ivaDovutaForfaitCents = Math.round(target.ivaIncassataCents * 0.5);
  }
  const { ceilingCents } = input;
  const ytdCommercialTotalCents = sum(months.map((month) => month.imponibileCents));
  return {
    year: input.year,
    months,
    quarters,
    ytdCommercialTotalCents,
    ceilingCents,
    ceilingExceeded: ceilingCents !== null && ytdCommercialTotalCents > ceilingCents,
    iresForfaitBaseCents: Math.round(ytdCommercialTotalCents * 0.03),
  };
}

/** Income, expenses and result per boat and per course (accrual basis). */
export function computeActivityExtract(input: Ledger) {
  const accounts = byId(input.accounts);
  const extract = (dimension: "boatId" | "courseId") => {
    const rows = new Map<
      string,
      { id: string; incomeCents: MoneyCents; expenseCents: MoneyCents; netCents: MoneyCents }
    >();
    for (const posting of input.postings) {
      const id = posting[dimension];
      const type = accounts.get(posting.accountId)?.type;
      if (!id || (type !== "income" && type !== "expense")) continue;
      const row = rows.get(id) ?? { id, incomeCents: 0, expenseCents: 0, netCents: 0 };
      if (type === "income") row.incomeCents -= posting.amountCents;
      else row.expenseCents += posting.amountCents;
      row.netCents = row.incomeCents - row.expenseCents;
      rows.set(id, row);
    }
    return [...rows.values()];
  };
  return { boats: extract("boatId"), courses: extract("courseId") };
}
