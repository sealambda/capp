import { ValidationError } from "../errors.ts";
import { AmountBelowSharesError, CashLimitExceededError, CommercialSharesError } from "./errors.ts";
import type {
  Account,
  AllocationKind,
  AllocationRow,
  CategorySplit,
  FiscalNature,
  MoneyCents,
  OpenItemRow,
  PaymentMethod,
  PostingRow,
} from "./types.ts";

// The primitives. This is the only file that writes debits and credits: recipes reach them
// through the book (`recipes/book.ts`), and each call emits one balanced group of postings (a "step").

/** The accounts the primitives post to by convention (Italian ASD chart of accounts). */
export const ACCOUNT = {
  cash: "1000",
  bank: "1010",
  pos: "1030",
  receivablesInstitutional: "1200",
  receivablesCommercial: "1210",
  inputVat: "1300",
  payablesInstructors: "2010",
  payablesSuppliers: "2020",
  outputVat: "2030",
  payablesFederations: "2040",
  deposits: "2050",
  equity: "3000",
  otherIncome: "4220",
  reimbursements: "5010",
  fees: "5060",
  partnerServices: "5070",
  badDebts: "5090",
} as const;

const LIQUID_BY_METHOD: Record<PaymentMethod, string> = {
  cash: ACCOUNT.cash,
  bank_transfer: ACCOUNT.bank,
  check: ACCOUNT.bank,
  pos_card: ACCOUNT.pos,
  satispay: ACCOUNT.pos,
  stripe: ACCOUNT.pos,
};

/** How a liquid account settles an open item; also how leftover credit is later applied. */
export const KIND_BY_LIQUID_ACCOUNT: Record<string, AllocationKind> = {
  [ACCOUNT.cash]: "cash_payment",
  [ACCOUNT.bank]: "bank_payment",
  [ACCOUNT.pos]: "pos_payment",
};

/** Money leaves by cash or through the bank; card and app providers only collect. */
export const OUTGOING_METHODS = ["bank_transfer", "cash", "check"] as const satisfies readonly PaymentMethod[];

/** Part of an open item that a step settles. `controlAccountCode` is the item's AR / AP account. */
export type Settlement = { openItemId: string; amountCents: MoneyCents; controlAccountCode: string };
type AllocationDraft = Omit<AllocationRow, "settlementOperationId">;

type Dimensions = {
  partyId?: string | null | undefined;
  nature?: FiscalNature | undefined;
  boatId?: string | null | undefined;
  courseId?: string | null | undefined;
  externalRef?: string | null | undefined;
};

const sum = (amounts: { amountCents: MoneyCents }[]) => amounts.reduce((total, row) => total + row.amountCents, 0);

/** What a payment provider withheld, which can never be the whole amount. */
function feeOn(total: MoneyCents, feeCents: MoneyCents | undefined) {
  const fee = feeCents ?? 0;
  if (fee < 0 || fee >= total) throw new ValidationError("The fee must be smaller than the amount");
  return fee;
}

/** What is left of an amount once its VAT is taken out. */
const netOf = (gross: MoneyCents, vatRateBps: number) =>
  vatRateBps > 0 ? Math.round((gross * 10000) / (10000 + vatRateBps)) : gross;

const natureOf = ({ defaultFiscalNature }: Account): FiscalNature =>
  defaultFiscalNature === "mixed" ? "none" : defaultFiscalNature;

export function createPrimitives(env: {
  accounts: Account[];
  /** The business date of the operation: every item and allocation it creates carries it. */
  date: string;
  /** `null` when the organization's jurisdiction has no statutory cash payment limit. */
  cashLimitCents: MoneyCents | null;
  /** L. 398/1991: input VAT is not deductible, so it stays inside the expense. */
  regime398: boolean;
  newId: (prefix: string) => string;
}) {
  const postings: PostingRow[] = [];
  const openItems: OpenItemRow[] = [];
  const allocations: AllocationDraft[] = [];
  const byCode = new Map(env.accounts.map((account) => [account.code, account]));
  let steps = 0;

  function account(code: string): Account {
    const found = byCode.get(code);
    if (!found?.active) throw new ValidationError(`Unknown account "${code}"`);
    return found;
  }

  function amount(cents: MoneyCents): MoneyCents {
    if (!Number.isInteger(cents) || cents <= 0) throw new ValidationError("Amounts must be a positive number of cents");
    return cents;
  }

  /** Zero amounts emit nothing (a fee of 0, a VAT of 0): the ledger refuses zero postings. */
  function post(stepIndex: number, code: string, amountCents: MoneyCents, dimensions: Dimensions = {}) {
    if (amountCents === 0) return null;
    const posted = account(code);
    const posting: PostingRow = {
      id: env.newId("pst"),
      accountId: posted.id,
      amountCents,
      stepIndex,
      partyId: dimensions.partyId ?? null,
      fiscalNature: dimensions.nature ?? natureOf(posted),
      boatId: dimensions.boatId ?? null,
      courseId: dimensions.courseId ?? null,
      externalRef: dimensions.externalRef ?? null,
    };
    postings.push(posting);
    return posting;
  }

  const toSplit = (posting: PostingRow): CategorySplit => ({
    accountId: posting.accountId,
    fiscalNature: posting.fiscalNature,
    ...(posting.boatId ? { boatId: posting.boatId } : {}),
    ...(posting.courseId ? { courseId: posting.courseId } : {}),
    amountCents: Math.abs(posting.amountCents),
  });

  function allocate(settlements: Settlement[], posting: PostingRow | null, kind: AllocationKind | undefined) {
    if (settlements.length === 0) return;
    if (!posting || !kind || sum(settlements) > Math.abs(posting.amountCents)) {
      throw new ValidationError("Allocations exceed the amount being settled");
    }
    for (const { openItemId, amountCents } of settlements) {
      allocations.push({
        id: env.newId("alc"),
        openItemId,
        settlementPostingId: posting.id,
        allocationDate: env.date,
        kind,
        amountCents: amount(amountCents),
      });
    }
  }

  /**
   * Credits receivables for `total`: the control account of every settled item, and
   * `unallocatedCode` with whatever is left over, which stays on the party as credit.
   */
  function creditReceivables(
    stepIndex: number,
    total: MoneyCents,
    settlements: Settlement[],
    unallocatedCode: string,
    kind: AllocationKind | undefined,
    dimensions: Dimensions,
  ) {
    const credits = new Map<string, MoneyCents>();
    const add = (code: string, cents: MoneyCents) => credits.set(code, (credits.get(code) ?? 0) + cents);
    for (const settlement of settlements) add(settlement.controlAccountCode, settlement.amountCents);
    const unallocated = total - sum(settlements);
    if (unallocated < 0) throw new ValidationError("Allocations exceed the amount being settled");
    if (unallocated > 0) add(unallocatedCode, unallocated);
    for (const [code, cents] of credits) {
      const posting = post(stepIndex, code, -cents, dimensions);
      allocate(
        settlements.filter((settlement) => settlement.controlAccountCode === code),
        posting,
        kind,
      );
    }
    return credits;
  }

  function liquid(method: PaymentMethod, cents: MoneyCents, outgoing: boolean) {
    if (outgoing && !OUTGOING_METHODS.some((allowed) => allowed === method)) {
      throw new ValidationError(`Payments cannot be made by "${method}"`);
    }
    if (method === "cash" && env.cashLimitCents !== null && cents > env.cashLimitCents) {
      throw new CashLimitExceededError();
    }
    return LIQUID_BY_METHOD[method];
  }

  return {
    ledger: { postings, openItems, allocations },

    /**
     * Someone owes the organization `grossCents`. Institutional: DR 1200, CR what is collected
     * for others (`shares`) and the income account for the rest. Commercial: DR 1210, CR income
     * net of VAT, CR 2030 VAT.
     * Creates the receivable open item and returns the settlement that pays it in full.
     */
    charge(input: {
      partyId: string;
      description: string;
      grossCents: MoneyCents;
      commercial: boolean;
      incomeAccountCode: string;
      vatRateBps: number;
      shares?: { accountCode: string; partyId: string; amountCents: MoneyCents }[] | undefined;
      dueDate?: string | undefined;
      boatId?: string | null | undefined;
      courseId?: string | null | undefined;
      externalRef?: string | null | undefined;
      invoiceStatus?: "not_required" | "pending" | "issued" | undefined;
      invoiceNumber?: string | null | undefined;
      invoicedAt?: number | null | undefined;
    }): Settlement {
      const stepIndex = steps++;
      const gross = amount(input.grossCents);
      const nature: FiscalNature = input.commercial ? "commercial" : "institutional";
      const control = account(input.commercial ? ACCOUNT.receivablesCommercial : ACCOUNT.receivablesInstitutional);
      const dimensions = {
        partyId: input.partyId,
        boatId: input.boatId,
        courseId: input.courseId,
        externalRef: input.externalRef,
      };
      const debit = post(stepIndex, control.code, gross, { ...dimensions, nature });

      let legs: { accountCode: string; amountCents: MoneyCents; partyId?: string; nature?: FiscalNature }[];
      if (input.commercial) {
        // shortcut: how VAT applies to a part collected for others is undecided; split it here once it is.
        if (input.shares?.length) throw new CommercialSharesError();
        const net = netOf(gross, input.vatRateBps);
        legs = [
          { accountCode: input.incomeAccountCode, amountCents: net, nature },
          { accountCode: ACCOUNT.outputVat, amountCents: gross - net, nature },
        ];
      } else {
        const shares = input.shares ?? [];
        const kept = gross - sum(shares);
        if (kept < 0) throw new AmountBelowSharesError();
        legs = [{ accountCode: input.incomeAccountCode, amountCents: kept, nature }, ...shares];
      }
      const credits = legs.flatMap(
        (leg) =>
          post(stepIndex, leg.accountCode, -leg.amountCents, {
            ...dimensions,
            partyId: leg.partyId ?? input.partyId,
            nature: leg.nature,
          }) ?? [],
      );

      const id = env.newId("oit");
      openItems.push({
        id,
        direction: "receivable",
        partyId: input.partyId,
        controlAccountId: control.id,
        sourcePostingId: debit?.id ?? "",
        itemDate: env.date,
        dueDate: input.dueDate ?? null,
        description: input.description,
        originalAmountCents: gross,
        categorySplitsJson: JSON.stringify(credits.map(toSplit)),
        ...(input.invoiceStatus ? { invoiceStatus: input.invoiceStatus } : {}),
        ...(input.invoiceNumber !== undefined ? { invoiceNumber: input.invoiceNumber } : {}),
        ...(input.invoicedAt !== undefined ? { invoicedAt: input.invoicedAt } : {}),
      });
      return { openItemId: id, amountCents: gross, controlAccountCode: control.code };
    },

    /**
     * Money comes in: DR the liquid account of the method (net of any provider fee, DR 5060),
     * CR receivables — settling open items, the rest staying as credit — or CR 2050 for a deposit.
     * Returns what was credited per account.
     */
    paymentReceived(input: {
      partyId: string;
      amountCents: MoneyCents;
      method: PaymentMethod;
      feeCents?: MoneyCents | undefined;
      counter: "receivables" | "deposit";
      settlements?: Settlement[] | undefined;
      /** Where money that settles nothing is credited: 1200 unless the payer is a commercial customer. */
      unallocatedAccountCode?: string | undefined;
      boatId?: string | null | undefined;
      externalRef?: string | null | undefined;
    }) {
      const stepIndex = steps++;
      const total = amount(input.amountCents);
      const fee = feeOn(total, input.feeCents);
      const dimensions = { partyId: input.partyId, externalRef: input.externalRef };
      const liquidCode = liquid(input.method, total, false);
      post(stepIndex, liquidCode, total - fee, dimensions);
      post(stepIndex, ACCOUNT.fees, fee, dimensions);
      if (input.counter === "deposit") {
        post(stepIndex, ACCOUNT.deposits, -total, { ...dimensions, boatId: input.boatId });
        return new Map([[ACCOUNT.deposits as string, total]]);
      }
      return creditReceivables(
        stepIndex,
        total,
        input.settlements ?? [],
        input.unallocatedAccountCode ?? ACCOUNT.receivablesInstitutional,
        KIND_BY_LIQUID_ACCOUNT[liquidCode],
        dimensions,
      );
    },

    /**
     * The organization owes someone: DR the expense (input VAT apart, DR 1300, only outside
     * L. 398/1991), CR the payable account. Creates the payable open item.
     */
    accrual(input: {
      partyId: string;
      description: string;
      amountCents: MoneyCents;
      expenseAccountCode: string;
      payableAccountCode: string;
      nature?: FiscalNature | undefined;
      boatId?: string | null | undefined;
      courseId?: string | null | undefined;
      inputVatCents?: MoneyCents | undefined;
      externalRef?: string | null | undefined;
    }) {
      const stepIndex = steps++;
      const total = amount(input.amountCents);
      const vat = env.regime398 ? 0 : (input.inputVatCents ?? 0);
      if (vat < 0 || vat >= total) throw new ValidationError("Input VAT must be smaller than the amount");
      const dimensions = {
        partyId: input.partyId,
        boatId: input.boatId,
        courseId: input.courseId,
        externalRef: input.externalRef,
      };
      const debits = [
        post(stepIndex, input.expenseAccountCode, total - vat, { ...dimensions, nature: input.nature }),
        post(stepIndex, ACCOUNT.inputVat, vat, dimensions),
      ].flatMap((posting) => posting ?? []);
      const payable = account(input.payableAccountCode);
      const credit = post(stepIndex, payable.code, -total, { partyId: input.partyId, externalRef: input.externalRef });
      openItems.push({
        id: env.newId("oit"),
        direction: "payable",
        partyId: input.partyId,
        controlAccountId: payable.id,
        sourcePostingId: credit?.id ?? "",
        itemDate: env.date,
        dueDate: null,
        description: input.description,
        originalAmountCents: total,
        categorySplitsJson: JSON.stringify(debits.map(toSplit)),
      });
    },

    /**
     * Money goes out: DR the counter account (a payable being settled, an expense paid on the
     * spot, 1200 for a refund, 2050 for a deposit returned), CR cash or bank.
     */
    paymentMade(input: {
      partyId?: string | null | undefined;
      amountCents: MoneyCents;
      method: PaymentMethod;
      counterAccountCode: string;
      settlements?: Settlement[] | undefined;
      nature?: FiscalNature | undefined;
      boatId?: string | null | undefined;
      courseId?: string | null | undefined;
      externalRef?: string | null | undefined;
    }) {
      const stepIndex = steps++;
      const total = amount(input.amountCents);
      const liquidCode = liquid(input.method, total, true);
      const dimensions = { partyId: input.partyId, externalRef: input.externalRef };
      const debit = post(stepIndex, input.counterAccountCode, total, {
        ...dimensions,
        nature: input.nature,
        boatId: input.boatId,
        courseId: input.courseId,
      });
      post(stepIndex, liquidCode, -total, dimensions);
      allocate(input.settlements ?? [], debit, KIND_BY_LIQUID_ACCOUNT[liquidCode]);
    },

    /**
     * Value moves between two accounts: DR `to` (net of a fee, DR 5060), CR `from`. With a `kind`
     * it also settles open items without cash: a credit note, a netting, a write-off.
     */
    transfer(input: {
      amountCents: MoneyCents;
      fromAccountCode: string;
      toAccountCode: string;
      feeCents?: MoneyCents | undefined;
      kind?: AllocationKind | undefined;
      partyId?: string | null | undefined;
      /** Receivables settled by the credit side. */
      settlementsFrom?: Settlement[] | undefined;
      /** Payables settled by the debit side. */
      settlementsTo?: Settlement[] | undefined;
      /** Of the credit side, when it is not the account's own. */
      nature?: FiscalNature | undefined;
      boatId?: string | null | undefined;
      courseId?: string | null | undefined;
    }) {
      const stepIndex = steps++;
      const total = amount(input.amountCents);
      const fee = feeOn(total, input.feeCents);
      const dimensions = { partyId: input.partyId, boatId: input.boatId, courseId: input.courseId };
      const debit = post(stepIndex, input.toAccountCode, total - fee, dimensions);
      post(stepIndex, ACCOUNT.fees, fee);
      if (input.settlementsFrom?.length) {
        creditReceivables(stepIndex, total, input.settlementsFrom, input.fromAccountCode, input.kind, dimensions);
      } else {
        post(stepIndex, input.fromAccountCode, -total, { ...dimensions, nature: input.nature });
      }
      allocate(input.settlementsTo ?? [], debit, input.kind);
    },

    /**
     * A balance from before the books begin: `cents` on the control account (positive: owed to the
     * organization), the rest on equity, because its income or cost is in the books kept until then.
     * With an `item` it can be settled like any other, and paying it is reported under what it was for.
     */
    opening(input: {
      partyId: string;
      controlAccountCode: string;
      cents: MoneyCents;
      item?: { description: string; accountCode: string; vatRateBps: number } | undefined;
    }) {
      const stepIndex = steps++;
      const { partyId, cents, item } = input;
      const control = account(input.controlAccountCode);
      const posting = post(stepIndex, control.code, cents, { partyId });
      post(stepIndex, ACCOUNT.equity, -cents, { partyId });
      if (!item) return;
      const total = amount(Math.abs(cents));
      const net = netOf(total, item.vatRateBps);
      const nature = natureOf(account(item.accountCode));
      const splits: CategorySplit[] = [
        { accountId: account(item.accountCode).id, fiscalNature: nature, amountCents: net },
        ...(net < total
          ? [{ accountId: account(ACCOUNT.outputVat).id, fiscalNature: nature, amountCents: total - net }]
          : []),
      ];
      openItems.push({
        id: env.newId("oit"),
        direction: cents > 0 ? "receivable" : "payable",
        partyId,
        controlAccountId: control.id,
        sourcePostingId: posting?.id ?? "",
        itemDate: env.date,
        dueDate: null,
        description: item.description,
        originalAmountCents: total,
        categorySplitsJson: JSON.stringify(splits),
      });
    },

    /** One raw double-entry posting (all lines share step 0; the entry balance check ensures zero-sum). */
    journalLine(input: {
      accountCode: string;
      side: "debit" | "credit";
      amountCents: MoneyCents;
      nature?: FiscalNature | undefined;
      partyId?: string | null | undefined;
      boatId?: string | null | undefined;
      courseId?: string | null | undefined;
      externalRef?: string | null | undefined;
    }) {
      const cents = amount(input.amountCents);
      post(0, input.accountCode, input.side === "debit" ? cents : -cents, {
        partyId: input.partyId,
        nature: input.nature,
        boatId: input.boatId,
        courseId: input.courseId,
        externalRef: input.externalRef,
      });
    },
  };
}
