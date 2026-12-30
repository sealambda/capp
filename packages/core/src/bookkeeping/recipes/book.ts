import { NotFoundError, ValidationError } from "../../errors.ts";
import { MixedReceivablesError, PaymentMethodRequiredError, PriceNotFoundError } from "../errors.ts";
import { asOffer, choosePrice, coursePrice, inForce, sharesOf } from "../prices.ts";
import { ACCOUNT, createPrimitives, type Settlement } from "../primitives.ts";
import { allocateProportional } from "../statements.ts";
import {
  type AllocationKind,
  type CategorySplit,
  type FiscalNature,
  hasTag,
  type MoneyCents,
  type OpenItemView,
  type PaymentMethod,
  type PriceRow,
  type PriceShare,
  parseJson,
  type ReceiptLine,
} from "../types.ts";
import type { CompileContext } from "./compiler.ts";
import type { AllocationInput, Payer } from "./schema.ts";

// What a recipe's `post` writes with: money moves in the words of the club ("charge", "receive",
// "pay"), and the book turns each into balanced postings, open items, allocations and a receipt.

type PriceSnapshot = { code: string; name: string; facts: Record<string, string>; grossAmountCents: MoneyCents };
type Receipt = { beneficiaryPartyId: string; payer?: Payer; method: PaymentMethod; lines: ReceiptLine[] };
type PaymentMeta = { method: PaymentMethod; payer?: Payer; externalRef?: string };

/**
 * Open items to settle, and how much of each. Calls given the same claims use them up in order, so
 * a netting followed by a payment splits one list of payables between them.
 */
type Claims = {
  requests: { item: OpenItemView; cents: MoneyCents }[];
  /** Someone spelled the amounts out: a payment that leaves some of them over is refused. */
  explicit: boolean;
};

/** What a movement is about; every value may be missing, as in the input it comes from. */
type About = { boat?: string | undefined; course?: string | undefined; externalRef?: string | undefined };

export type Book = ReturnType<typeof createBook>["book"];

export function createBook(recipeId: string, date: string, context: CompileContext) {
  const primitives = createPrimitives({
    accounts: context.accounts,
    date,
    cashLimitCents: context.profile.cashLimitCents,
    regime398: hasTag(context.profile, "regime-398"),
    newId: context.newId,
  });
  const parties = new Map(context.parties.map((entry) => [entry.party.id, entry]));
  const boats = new Map(context.boats.map((boat) => [boat.id, boat]));
  const courses = new Map(context.courses.map((course) => [course.id, course]));
  const offers = context.prices.filter((price) => inForce(price, date)).map(asOffer);
  const accountsByCode = new Map(context.accounts.map((account) => [account.code, account]));
  const accountsById = new Map(context.accounts.map((account) => [account.id, account]));
  const itemsById = new Map(context.openItems.map((item) => [item.id, item]));

  /** What is still open on each existing item as this operation settles it. */
  const open = new Map<string, MoneyCents>();
  const priceSnapshot: PriceSnapshot[] = [];
  const totals = { chargedCents: 0, receivedCents: 0, paidCents: 0, movedCents: 0 };
  let lastCharge: Settlement | undefined;
  let receipt: Receipt | null = null;
  let paymentMeta: PaymentMeta | null = null;

  const total = (settlements: Settlement[]) => settlements.reduce((sum, { amountCents }) => sum + amountCents, 0);
  const left = (claims: Claims) => claims.requests.reduce((sum, { cents }) => sum + cents, 0);

  function party(id: string) {
    const found = parties.get(id);
    if (!found) throw new NotFoundError(`Party ${id} not found`);
    return found;
  }

  function boat(id: string) {
    const found = boats.get(id);
    if (!found) throw new NotFoundError(`Boat ${id} not found`);
    return found;
  }

  function course(id: string) {
    const found = courses.get(id);
    if (!found) throw new NotFoundError(`Course ${id} not found`);
    return found;
  }

  function sharePartyId(share: PriceShare) {
    const id = "partyId" in share ? share.partyId : context.partyIdsByCode[share.partyCode];
    if (!id) throw new ValidationError("A price is shared with a party that no longer exists");
    return id;
  }

  // ── Prices ──

  type Facts = Record<string, string | number | undefined>;

  const known = (facts: Facts): Record<string, string> =>
    Object.fromEntries(
      Object.entries(facts).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)]])),
    );

  /** Keeps what a price said on the day, for the operation's record. */
  function note({ code, name, grossAmountCents }: PriceRow, facts: Record<string, string>) {
    if (!priceSnapshot.some((entry) => entry.code === code))
      priceSnapshot.push({ code, name, facts, grossAmountCents });
  }

  /** The price of `tag` that fits the facts best, or the one `code` names; there must be one (see `choosePrice`). */
  function price(tag: string, facts: Facts, code?: string): PriceRow {
    const found = choosePrice(offers, { tag, facts: known(facts), code });
    if (!found)
      throw new PriceNotFoundError(`No single price ${code ?? JSON.stringify(facts)} for "${tag}" on ${date}`);
    note(found, known(facts));
    return found;
  }

  /** What a course costs that person, before anything agreed with them (see `coursePrice`). */
  function courseCost(courseId: string, partyId: string, variant: string | undefined) {
    const facts = known({ role: party(partyId).pricingRole, variant });
    const cost = coursePrice(offers, course(courseId), { variant, facts });
    // Any price can be linked, a reimbursement's too: what a course earns never lands on a cost.
    if (cost.price && accountsByCode.get(cost.price.defaultAccountCode)?.type !== "income") {
      throw new ValidationError(`Price ${cost.price.code} is not something the club charges`);
    }
    if (cost.price) note(cost.price, facts);
    return cost;
  }

  // ── Open items ──

  const openOn = (item: OpenItemView) => open.get(item.id) ?? item.originalAmountCents - item.allocatedCents;
  const existing = (openItemId: string) => {
    const item = itemsById.get(openItemId);
    if (!item) throw new NotFoundError(`Open item ${openItemId} not found`);
    return item;
  };

  /** The items someone ticked, each for the amount they gave it. */
  const claims = (list: readonly AllocationInput[]): Claims => ({
    explicit: true,
    requests: list.map((row) => ({ item: existing(row.openItemId), cents: row.amountCents })),
  });

  /** Those items, each for everything still open on it. */
  const whole = (openItemIds: readonly string[]): Claims => ({
    explicit: false,
    requests: openItemIds.map(existing).map((item) => ({ item, cents: openOn(item) })),
  });

  /** Everything a person owes, oldest first. */
  function oldestFirst(partyId: string): Claims {
    const candidates = context.openItems.filter(
      (item) => item.partyId === partyId && item.direction === "receivable" && openOn(item) > 0,
    );
    // One kind of debt at a time, the oldest one's: membership charges and commercial invoices
    // are never settled together (receipts and VAT must each stay on their own side).
    const control = candidates[0]?.controlAccountId;
    return {
      explicit: false,
      requests: candidates
        .filter((item) => item.controlAccountId === control)
        .map((item) => ({ item, cents: openOn(item) })),
    };
  }

  type Target = { partyId: string; direction: OpenItemView["direction"]; controlAccountCode?: string };

  /** Settles claims in order, at most `budget` cents in all; what was charged just now is settled as it is. */
  function settle(from: Claims | Settlement[] | undefined, target: Target, budget?: MoneyCents): Settlement[] {
    if (!from) return [];
    if (Array.isArray(from)) return from;
    let budgetLeft = budget ?? Number.POSITIVE_INFINITY;
    const settlements: Settlement[] = [];
    for (const request of from.requests) {
      const take = Math.min(request.cents, budgetLeft);
      if (take <= 0) continue;
      const { item } = request;
      const control = accountsById.get(item.controlAccountId);
      const mismatch =
        item.partyId !== target.partyId ||
        item.direction !== target.direction ||
        (target.controlAccountCode !== undefined && control?.code !== target.controlAccountCode);
      if (mismatch || !control) throw new ValidationError(`Open item ${item.id} cannot be settled by this operation`);
      if (take > openOn(item)) throw new ValidationError(`Open item ${item.id} has less than ${take} cents open`);
      open.set(item.id, openOn(item) - take);
      request.cents -= take;
      budgetLeft -= take;
      settlements.push({ openItemId: item.id, amountCents: take, controlAccountCode: control.code });
    }
    return settlements;
  }

  /** Amounts someone spelled out must all be used: leftovers mean they exceed the payment. */
  function assertUsedUp(from: Claims | Settlement[] | undefined) {
    if (from && !Array.isArray(from) && from.explicit && left(from) > 0) {
      throw new ValidationError("The allocations add up to more than the amount");
    }
  }

  const itemDescription = (openItemId: string) =>
    itemsById.get(openItemId)?.description ??
    primitives.ledger.openItems.find((item) => item.id === openItemId)?.description ??
    "";

  // ── Money moves. An amount of zero writes nothing. ──

  /** Someone owes the club: a price, an amount, or an amount instead of the price (its shares stay). */
  function charge(
    input: About & {
      party: string;
      price?: PriceRow | undefined;
      amountCents?: MoneyCents | undefined;
      /** Where the income goes when no price says it. */
      incomeAccount?: string | undefined;
      /** Basis points (2200 = 22%), for commercial charges only; the price's own by default. */
      vatRateBps?: number;
      /**
       * `by_role`: non-members are commercial customers (1210, VAT); everyone else institutional.
       * `commercial`: always a commercial sale, whoever buys.
       */
      routing: "institutional" | "by_role" | "commercial";
      /** Italian line text for statements and receipts. */
      description: string;
      dueDate?: string | undefined;
      invoiceStatus?: "not_required" | "pending" | "issued" | undefined;
      invoiceNumber?: string | null | undefined;
      invoicedAt?: number | null | undefined;
    },
  ): Settlement {
    const { party: partyId, price: rule, description, externalRef, dueDate } = input;
    const grossCents = input.amountCents ?? rule?.grossAmountCents;
    if (grossCents === undefined) throw new PriceNotFoundError(`No price or amount for "${recipeId}" on ${date}`);
    const commercial =
      input.routing === "commercial" || (input.routing === "by_role" && party(partyId).pricingRole === "non_member");
    const incomeAccountCode =
      (commercial && rule?.commercialAccountCode) || rule?.defaultAccountCode || input.incomeAccount;
    if (!incomeAccountCode) throw new ValidationError(`Recipe ${recipeId}: the charge lacks an account`);
    const shares = (rule ? sharesOf(rule) : []).map((share) => ({ ...share, partyId: sharePartyId(share) }));
    const isCost = (share: PriceShare) => accountsByCode.get(share.accountCode)?.type === "expense";
    const dimensions = { boatId: input.boat, courseId: input.course };
    const charged = primitives.charge({
      ...dimensions,
      partyId,
      description,
      grossCents,
      commercial,
      incomeAccountCode,
      vatRateBps: input.vatRateBps ?? rule?.commercialVatRateBps ?? 0,
      shares: shares.filter((share) => !isCost(share)),
      dueDate,
      externalRef,
      invoiceStatus: input.invoiceStatus,
      invoiceNumber: input.invoiceNumber,
      invoicedAt: input.invoicedAt,
    });
    // Their part is fixed: what is charged, or whether it is ever paid, does not change it.
    for (const cost of shares.filter(isCost)) {
      primitives.accrual({
        ...dimensions,
        partyId: cost.partyId,
        // Whose it is, so the partner's invoice can be ticked off person by person.
        description: `${description} – ${party(partyId).party.displayName}`,
        amountCents: cost.amountCents,
        expenseAccountCode: cost.accountCode,
        payableAccountCode: ACCOUNT.payablesSuppliers,
        nature: commercial ? "commercial" : undefined,
      });
    }
    totals.chargedCents += grossCents;
    lastCharge = charged;
    return charged;
  }

  /** Money comes in. What settles nothing stays with the payer as credit. */
  function receive(
    input: About & {
      party: string;
      method: PaymentMethod | undefined;
      /** Defaults to all of what `settles` names. */
      amountCents?: MoneyCents | undefined;
      feeCents?: MoneyCents | undefined;
      /** `deposit`: held for the payer, not earned: never on a receipt. */
      counter?: "receivables" | "deposit";
      settles?: Claims | Settlement[];
      /** Issue a receipt for what lands on members' receivables. */
      receipt?: boolean;
      payer?: Payer | undefined;
    },
  ) {
    const { party: partyId, method, payer, externalRef, counter = "receivables" } = input;
    const settlements = settle(input.settles, { partyId, direction: "receivable" }, input.amountCents);
    assertUsedUp(input.settles);
    const [first, ...others] = settlements;
    if (others.some((settlement) => settlement.controlAccountCode !== first?.controlAccountCode)) {
      throw new MixedReceivablesError();
    }
    const amountCents = input.amountCents ?? total(settlements);
    if (amountCents === 0) return;
    if (!method) throw new PaymentMethodRequiredError();
    const credited = primitives.paymentReceived({
      partyId,
      amountCents,
      method,
      feeCents: input.feeCents,
      counter,
      settlements,
      // What settles nothing stays as credit beside what it settles, or on the payer's own side.
      unallocatedAccountCode:
        first?.controlAccountCode ??
        (party(partyId).pricingRole === "non_member"
          ? ACCOUNT.receivablesCommercial
          : ACCOUNT.receivablesInstitutional),
      boatId: input.boat,
      externalRef,
    });
    totals.receivedCents += amountCents;
    paymentMeta = { method, ...(payer ? { payer } : {}), ...(externalRef ? { externalRef } : {}) };

    const institutionalCents = credited.get(ACCOUNT.receivablesInstitutional) ?? 0;
    if (!input.receipt || counter === "deposit" || institutionalCents <= 0) return;
    if (receipt) throw new Error(`Recipe ${recipeId}: an operation issues at most one receipt`);
    const lines = settlements
      .filter((settlement) => settlement.controlAccountCode === ACCOUNT.receivablesInstitutional)
      .map(({ openItemId, amountCents: paid }) => ({ description: itemDescription(openItemId), amountCents: paid }));
    const advance = institutionalCents - lines.reduce((sum, line) => sum + line.amountCents, 0);
    if (advance > 0) lines.push({ description: context.profile.receipt.advanceLine, amountCents: advance });
    receipt = { beneficiaryPartyId: partyId, method, lines, ...(payer ? { payer } : {}) };
  }

  /** The club owes someone: an instructor's reimbursement, a supplier's bill. */
  function accrue(
    input: About & {
      party: string | undefined;
      description: string;
      price?: PriceRow;
      amountCents?: MoneyCents | undefined;
      /** These two when no price says them. */
      expenseAccount?: string;
      payableAccount?: string;
      nature?: FiscalNature;
    },
  ) {
    const { party: partyId, price: rule } = input;
    const amountCents = input.amountCents ?? rule?.grossAmountCents;
    const expenseAccountCode = input.expenseAccount ?? rule?.defaultAccountCode;
    const payableAccountCode = input.payableAccount ?? rule?.payableAccountCode;
    if (!partyId || amountCents === undefined || !expenseAccountCode || !payableAccountCode) {
      throw new Error(`Recipe ${recipeId}: the accrual lacks a party, an amount or an account`);
    }
    primitives.accrual({
      partyId,
      description: input.description,
      amountCents,
      expenseAccountCode,
      payableAccountCode,
      nature: input.nature,
      boatId: input.boat,
      courseId: input.course,
      externalRef: input.externalRef,
    });
  }

  /** Money goes out, against what is owed on `counterAccount` or straight to an expense. */
  function pay(
    input: About & {
      party?: string | undefined;
      method: PaymentMethod | undefined;
      /** Defaults to all of what `settles` names. */
      amountCents?: MoneyCents;
      counterAccount: string;
      settles?: Claims;
      nature?: FiscalNature;
    },
  ) {
    const { party: partyId, method, counterAccount: counterAccountCode, externalRef } = input;
    const settlements = partyId
      ? settle(
          input.settles,
          { partyId, direction: "payable", controlAccountCode: counterAccountCode },
          input.amountCents,
        )
      : [];
    const amountCents = input.amountCents ?? total(settlements);
    if (amountCents === 0) return;
    if (!method) throw new PaymentMethodRequiredError();
    primitives.paymentMade({
      partyId,
      amountCents,
      method,
      counterAccountCode,
      settlements,
      nature: input.nature,
      boatId: input.boat,
      courseId: input.course,
      externalRef,
    });
    totals.paidCents += amountCents;
    paymentMeta = { method, ...(externalRef ? { externalRef } : {}) };
  }

  /** What a person owes and what they are owed cancel out, as far as the smaller of the two goes. */
  function net(input: { party: string; receivables: Claims; payables: Claims; payableAccount: string }) {
    const amountCents = Math.min(left(input.receivables), left(input.payables));
    if (amountCents === 0) return;
    const { party: partyId, payableAccount: controlAccountCode } = input;
    primitives.transfer({
      amountCents,
      fromAccountCode: ACCOUNT.receivablesInstitutional,
      toAccountCode: controlAccountCode,
      kind: "netting",
      partyId,
      settlementsFrom: settle(input.receivables, { partyId, direction: "receivable" }, amountCents),
      settlementsTo: settle(input.payables, { partyId, direction: "payable", controlAccountCode }, amountCents),
    });
    totals.movedCents += amountCents;
  }

  /** Less is owed than was booked: those payables shrink, and the expenses behind them. */
  function reduce(input: {
    party: string;
    settles: Claims;
    amountCents?: MoneyCents | undefined;
    payableAccount: string;
  }) {
    const { party: partyId, payableAccount: controlAccountCode, amountCents: wanted } = input;
    const settlements = settle(input.settles, { partyId, direction: "payable", controlAccountCode }, wanted);
    assertUsedUp(input.settles);
    if (wanted !== undefined && total(settlements) !== wanted) {
      throw new ValidationError("The amount is more than what is owed on what was picked");
    }
    for (const { openItemId, amountCents } of settlements) {
      // Each expense shrinks where it was booked: same account, nature, boat and course.
      const booked = parseJson<CategorySplit[]>(existing(openItemId).categorySplitsJson);
      const parts = allocateProportional(
        amountCents,
        booked.map((split) => split.amountCents),
      );
      booked.forEach((split, index) => {
        const part = parts[index];
        if (!part) return;
        primitives.transfer({
          amountCents: part,
          fromAccountCode: accountsById.get(split.accountId)?.code ?? split.accountId,
          toAccountCode: controlAccountCode,
          kind: "credit_note",
          partyId,
          settlementsTo: [{ openItemId, amountCents: part, controlAccountCode }],
          nature: split.fiscalNature,
          boatId: split.boatId,
          courseId: split.courseId,
        });
      });
      totals.movedCents += amountCents;
    }
  }

  /** From one account to another, settling the party's receivables on the way if any are named. */
  function transfer(
    input: Omit<About, "externalRef"> & {
      from: string;
      to: string;
      /** Defaults to all of what `settles` names. */
      amountCents?: MoneyCents;
      feeCents?: MoneyCents | undefined;
      kind?: AllocationKind;
      party?: string;
      settles?: Claims;
    },
  ) {
    const { party: partyId } = input;
    const settlementsFrom = partyId
      ? settle(input.settles, { partyId, direction: "receivable" }, input.amountCents)
      : [];
    const amountCents = input.amountCents ?? total(settlementsFrom);
    if (amountCents === 0) return;
    primitives.transfer({
      amountCents,
      fromAccountCode: input.from,
      toAccountCode: input.to,
      feeCents: input.feeCents,
      kind: input.kind,
      partyId,
      settlementsFrom,
      settlementsTo: [],
      boatId: input.boat,
      courseId: input.course,
    });
    totals.movedCents += amountCents;
  }

  /** What someone owed the club, was owed by it or had paid ahead on the day its books here begin. */
  function opening(input: {
    party: string;
    balance: "owes_us" | "we_owe" | "paid_ahead";
    amountCents: MoneyCents;
    /** What it was for. A federation's part is owed on its own account, like the parts collected since. */
    account?: string | undefined;
    vatRateBps?: number | undefined;
    description: string;
  }) {
    const { party: partyId, balance, amountCents, account: accountCode, description } = input;
    const category = accountCode ? accountsByCode.get(accountCode) : undefined;
    // An advance may not say what it is for. Not by role, as in `receive`: cards may start only after that day.
    const commercial = category
      ? category.defaultFiscalNature === "commercial"
      : party(partyId).party.kind === "organization";
    const receivables = commercial ? ACCOUNT.receivablesCommercial : ACCOUNT.receivablesInstitutional;
    const refuse = (why: string) =>
      new ValidationError(`${party(partyId).party.displayName}, "${description}": ${why}`);
    if (balance === "paid_ahead") {
      primitives.opening({ partyId, controlAccountCode: receivables, cents: -amountCents });
      totals.movedCents += amountCents;
    } else if (balance === "owes_us") {
      if (category?.type !== "income") throw refuse("what is owed to the club needs an income account");
      if (commercial && input.vatRateBps === undefined) throw refuse("a commercial debt needs its VAT rate, 0 if none");
      const item = { description, accountCode: category.code, vatRateBps: commercial ? (input.vatRateBps ?? 0) : 0 };
      primitives.opening({ partyId, controlAccountCode: receivables, cents: amountCents, item });
      totals.chargedCents += amountCents;
    } else {
      const federation = category?.code === ACCOUNT.payablesFederations;
      if (!federation && category?.type !== "expense") {
        throw refuse(`what the club owes needs an expense account, or ${ACCOUNT.payablesFederations} for a federation`);
      }
      const payable =
        category.code === ACCOUNT.reimbursements ? ACCOUNT.payablesInstructors : ACCOUNT.payablesSuppliers;
      primitives.opening({
        partyId,
        controlAccountCode: federation ? category.code : payable,
        cents: -amountCents,
        // What goes to a federation is paid as a sum, never item by item.
        item: federation ? undefined : { description, accountCode: category.code, vatRateBps: 0 },
      });
      totals.movedCents += amountCents;
    }
  }

  /** One line of a manual entry, as an accountant writes it. */
  function line(
    input: About & {
      account: string;
      side: "debit" | "credit";
      amountCents: MoneyCents;
      nature?: FiscalNature | undefined;
      party?: string | undefined;
    },
  ) {
    primitives.journalLine({
      accountCode: input.account,
      side: input.side,
      amountCents: input.amountCents,
      nature: input.nature,
      partyId: input.party,
      boatId: input.boat,
      courseId: input.course,
      externalRef: input.externalRef,
    });
    if (input.side === "debit") totals.movedCents += input.amountCents;
  }

  return {
    book: {
      party,
      boat,
      course,
      price,
      courseCost,
      claims,
      whole,
      oldestFirst,
      charge,
      receive,
      accrue,
      pay,
      net,
      reduce,
      transfer,
      opening,
      line,
    },
    written: () => ({ ...primitives.ledger, receipt, priceSnapshot, paymentMeta, totals, lastCharge }),
  };
}
