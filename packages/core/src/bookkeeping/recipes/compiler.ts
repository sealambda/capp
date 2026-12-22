import { NotFoundError, ValidationError } from "../../errors.ts";
import { type CardTypeRule, computeCardValidity } from "../../membership/cards.ts";
import {
  MixedReceivablesError,
  PaymentMethodRequiredError,
  PriceNotFoundError,
  UnbalancedEntryError,
} from "../errors.ts";
import type { ActivityRef, CourseRef, PartyFiscalContext } from "../ports.ts";
import { asOffer, choosePrice, inForce, sharesOf } from "../prices.ts";
import { ACCOUNT, createPrimitives, type Settlement } from "../primitives.ts";
import { allocateProportional } from "../statements.ts";
import {
  type Account,
  type AllocationRow,
  type CategorySplit,
  type DomainEffect,
  type FiscalNature,
  hasTag,
  type MoneyCents,
  type OpenItemRow,
  type OpenItemView,
  type OperationSummary,
  type OrgBookkeepingProfile,
  type PaymentMethod,
  type PostingRow,
  type PriceRow,
  type PriceShare,
  parseJson,
  type ReceiptLine,
} from "../types.ts";
import {
  type Expr,
  type Field,
  holds,
  type PriceLookup,
  type Recipe,
  type RecipeInput,
  type Settle,
  type Step,
} from "./schema.ts";

/** Everything a recipe needs to know about the world, loaded up front so compiling stays pure. */
export interface CompileContext {
  profile: OrgBookkeepingProfile;
  accounts: Account[];
  /** The prices in force on the operation's date. */
  prices: PriceRow[];
  /** Every party the input refers to, as of the operation's date. */
  parties: PartyFiscalContext[];
  /** Parties that price shares name by code (`UISP`) → their id. */
  partyIdsByCode: Record<string, string>;
  boats: ActivityRef[];
  courses: CourseRef[];
  /** The open items of those parties. */
  openItems: OpenItemView[];
  /** Organization's membership card definitions (validity periods, grace days, federation flag). */
  cardTypes: CardTypeRule[];
  newId: (prefix: string) => string;
}

type PriceSnapshot = { code: string; name: string; facts: Record<string, string>; grossAmountCents: MoneyCents };
type Payer = { name: string; taxCode?: string };
type PaymentMeta = { method: PaymentMethod; payer?: Payer; externalRef?: string };

export interface CompiledOperation {
  occurredOn: string;
  postings: PostingRow[];
  openItems: OpenItemRow[];
  allocations: Omit<AllocationRow, "settlementOperationId">[];
  /** A payment landed on members' receivables: the service turns this into the numbered receipt. */
  receipt: { beneficiaryPartyId: string; payer?: Payer; method: PaymentMethod; lines: ReceiptLine[] } | null;
  effects: DomainEffect[];
  priceSnapshot: PriceSnapshot[];
  paymentMeta: PaymentMeta | null;
  summary: OperationSummary;
}

/** The parties, boats and courses an input refers to, and whether it overrides a price. */
export function collectReferences(
  fields: Record<string, Field>,
  input: RecipeInput,
  found = { partyIds: new Set<string>(), boatIds: new Set<string>(), courseIds: new Set<string>(), override: false },
) {
  for (const [name, field] of Object.entries(fields)) {
    const value = input[name];
    if (value === undefined) continue;
    if (field.type === "party") found.partyIds.add(String(value));
    else if (field.type === "boat") found.boatIds.add(String(value));
    else if (field.type === "course") found.courseIds.add(String(value));
    else if (field.type === "money" && field.override) found.override = true;
    else if (field.type === "list")
      for (const row of value as RecipeInput[]) collectReferences(field.fields, row, found);
  }
  return found;
}

/** The price tags a recipe looks up, so the service knows which parties its shares need. */
export function priceTags(steps: Step[]): string[] {
  return steps.flatMap((step) => {
    if (step.step === "when") return priceTags(step.then);
    if (step.step === "forEach") return priceTags(step.do);
    return "price" in step && step.price ? [step.price].flat().map((lookup) => lookup.tag) : [];
  });
}

const total = (settlements: Settlement[]) => settlements.reduce((sum, settlement) => sum + settlement.amountCents, 0);

/**
 * (recipe, input, context) → the postings, open items, allocations and side effects of one
 * operation. Pure: same arguments (and id generator), same result. `input` must already have
 * passed the recipe's schema.
 */
export function compileOperation(recipe: Recipe, input: RecipeInput, context: CompileContext): CompiledOperation {
  const date = String(input.date);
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
  const cardTypes = new Map(context.cardTypes.map((card) => [card.code, card]));
  const offers = context.prices.filter((price) => inForce(price, date)).map(asOffer);
  // A price field holds a code: `{price.name}` reads through it, as `{boat.name}` does through an id.
  const records = new Map<string, object>([
    ...boats,
    ...courses,
    ...offers.map((offer) => [offer.code, offer] as const),
  ]);
  const accountsByCode = new Map(context.accounts.map((account) => [account.code, account]));
  const accountsById = new Map(context.accounts.map((account) => [account.id, account]));
  const itemsById = new Map(context.openItems.map((item) => [item.id, item]));

  type Vars = Record<string, unknown>;
  type Request = { item: OpenItemView; cents: MoneyCents };
  /** What is still open on each existing item as this operation's steps settle it. */
  const open = new Map<string, MoneyCents>();
  /** Allocation lists shared between steps (see `Settle`), and whether the input spelled them out. */
  const queues = new Map<string, { requests: Request[]; explicit: boolean }>();
  const priceSnapshot: PriceSnapshot[] = [];
  const totals = { chargedCents: 0, receivedCents: 0, paidCents: 0, movedCents: 0 };
  const charges: Settlement[] = [];
  let lastCharge: Settlement | undefined;
  let receipt: CompiledOperation["receipt"] = null;
  let paymentMeta: PaymentMeta | null = null;

  const fiscal = (partyId: string) => {
    const found = parties.get(partyId);
    if (!found) throw new NotFoundError(`Party ${partyId} not found`);
    return found;
  };

  function sharePartyId(share: PriceShare) {
    const id = "partyId" in share ? share.partyId : context.partyIdsByCode[share.partyCode];
    if (!id) throw new ValidationError("A price is shared with a party that no longer exists");
    return id;
  }

  function resolve(path: string, vars: Vars): unknown {
    const [head = "", ...rest] = path.split(".");
    let value = head in vars ? vars[head] : input[head];
    for (const key of rest) {
      // A boat or course is stored as its id: step through to the record it names.
      const target = typeof value === "string" ? records.get(value) : value;
      value = target && typeof target === "object" ? (target as Vars)[key] : undefined;
    }
    return value;
  }

  function tryPriceRule(lookup: PriceLookup, vars: Vars): PriceRow | undefined {
    const rawFacts = Object.entries(lookup.facts).map(([name, expr]) => [name, evaluate(expr, vars)] as const);
    const missingFact = rawFacts.some(([, value]) => value === undefined || value === null);
    const code = lookup.pick ? text(lookup.pick, vars) : undefined;
    if (lookup.optional && ((missingFact && code === undefined) || (lookup.pick && code === undefined))) {
      return undefined;
    }
    const facts = Object.fromEntries(
      rawFacts
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([name, value]) => [name, String(value)]),
    );
    const price = choosePrice(offers, { tag: lookup.tag, facts, code });
    if (!price) {
      if (lookup.optional && code === undefined) return undefined;
      throw new PriceNotFoundError(`No single price ${code ?? JSON.stringify(facts)} for "${lookup.tag}" on ${date}`);
    }
    if (!priceSnapshot.some((entry) => entry.code === price.code)) {
      priceSnapshot.push({ code: price.code, name: price.name, facts, grossAmountCents: price.grossAmountCents });
    }
    return price;
  }

  function priceRule(lookup: PriceLookup, vars: Vars): PriceRow {
    const price = tryPriceRule(lookup, vars);
    if (!price) {
      throw new PriceNotFoundError(`No single price for "${lookup.tag}" on ${date}`);
    }
    return price;
  }

  function evaluate(expr: Expr, vars: Vars): unknown {
    switch (expr.op) {
      case "const":
        return expr.value;
      case "ref":
        return resolve(expr.path, vars);
      case "count": {
        const list = resolve(expr.path, vars);
        return Array.isArray(list) ? list.length : 0;
      }
      case "pricingRole":
        return fiscal(String(evaluate(expr.party, vars))).pricingRole;
      case "coalesce":
        for (const candidate of expr.exprs) {
          const value = evaluate(candidate, vars);
          if (value !== undefined && value !== null) return value;
        }
        return undefined;
      case "lookupPrice": {
        const matched = tryPriceRule(expr, vars);
        return matched?.grossAmountCents;
      }
    }
  }

  const optional = (expr: Expr | undefined, vars: Vars) => (expr ? evaluate(expr, vars) : undefined);
  const text = (expr: Expr | undefined, vars: Vars) => {
    const value = optional(expr, vars);
    return typeof value === "string" ? value : undefined;
  };
  const cents = (expr: Expr | undefined, vars: Vars) => {
    const value = optional(expr, vars);
    return typeof value === "number" ? value : undefined;
  };
  const describe = (template: string, vars: Vars) =>
    template.replace(/\{([\w.]+)\}/g, (_, path: string) => String(resolve(path, vars) ?? ""));

  const openOn = (item: OpenItemView) => open.get(item.id) ?? item.originalAmountCents - item.allocatedCents;
  const existing = (openItemId: string) => {
    const item = itemsById.get(openItemId);
    if (!item) throw new NotFoundError(`Open item ${openItemId} not found`);
    return item;
  };

  type Target = { partyId: string; direction: OpenItemView["direction"]; controlAccountCode?: string };

  /** Lazily builds and caches the mutable request queue for a `{ mode: "requests" }` spec. */
  function getQueue(spec: Extract<Settle, { mode: "requests" }>, oldestFirst: () => Request[], vars: Vars) {
    let queue = queues.get(spec.path);
    if (!queue) {
      const list = resolve(spec.path, vars) as { openItemId: string; amountCents: MoneyCents }[] | undefined;
      queue = list
        ? {
            explicit: true,
            requests: list.map((row) => ({ item: existing(row.openItemId), cents: row.amountCents })),
          }
        : { explicit: false, requests: spec.fifoDefault ? oldestFirst() : [] };
      queues.set(spec.path, queue);
    }
    return queue;
  }

  const oldestFirstFor = (target: Target) => (): Request[] => {
    const candidates = context.openItems.filter(
      (item) =>
        item.partyId === target.partyId &&
        item.direction === target.direction &&
        openOn(item) > 0 &&
        (!target.controlAccountCode || accountsById.get(item.controlAccountId)?.code === target.controlAccountCode),
    );
    // One kind of debt at a time, the oldest one's: membership charges and commercial invoices
    // are never settled together (receipts and VAT must each stay on their own side).
    const control = candidates[0]?.controlAccountId;
    return candidates
      .filter((item) => item.controlAccountId === control)
      .map((item) => ({ item, cents: openOn(item) }));
  };

  function queueRemaining(spec: Settle, target: Target, vars: Vars): MoneyCents {
    if (spec.mode !== "requests") return Number.POSITIVE_INFINITY;
    return getQueue(spec, oldestFirstFor(target), vars).requests.reduce((sum, r) => sum + r.cents, 0);
  }

  /** Turns a `Settle` spec into concrete settlements, taking at most `budget` cents in all. */
  function settle(spec: Settle | undefined, target: Target, budget: MoneyCents | undefined, vars: Vars): Settlement[] {
    if (!spec) return [];
    if (spec.mode === "last_charge") {
      if (!lastCharge) throw new Error(`Recipe ${recipe.recipeId}: no charge precedes the payment`);
      return [lastCharge];
    }
    if (spec.mode === "all_charges") {
      if (charges.length === 0) throw new Error(`Recipe ${recipe.recipeId}: no charges precede the payment`);
      return [...charges];
    }
    const oldestFirst = oldestFirstFor(target);
    let requests: Request[];
    if (spec.mode === "fifo") requests = oldestFirst();
    else if (spec.mode === "items") {
      requests = (resolve(spec.path, vars) as string[]).map((id) => ({
        item: existing(id),
        cents: openOn(existing(id)),
      }));
    } else {
      requests = getQueue(spec, oldestFirst, vars).requests;
    }

    let left = budget ?? Number.POSITIVE_INFINITY;
    const settlements: Settlement[] = [];
    for (const request of requests) {
      const take = Math.min(request.cents, left);
      if (take <= 0) continue;
      const { item } = request;
      const control = accountsById.get(item.controlAccountId);
      const mismatch =
        item.partyId !== target.partyId ||
        item.direction !== target.direction ||
        !control ||
        (target.controlAccountCode !== undefined && control.code !== target.controlAccountCode);
      if (mismatch || !control) throw new ValidationError(`Open item ${item.id} cannot be settled by this operation`);
      if (take > openOn(item)) throw new ValidationError(`Open item ${item.id} has less than ${take} cents open`);
      open.set(item.id, openOn(item) - take);
      request.cents -= take;
      left -= take;
      settlements.push({ openItemId: item.id, amountCents: take, controlAccountCode: control.code });
    }
    return settlements;
  }

  /** Allocations the input spelled out must all be used: leftovers mean they exceed the amount. */
  function assertConsumed(spec: Settle | undefined) {
    const queue = spec?.mode === "requests" ? queues.get(spec.path) : undefined;
    if (queue?.explicit && queue.requests.some((request) => request.cents > 0)) {
      throw new ValidationError("The allocations add up to more than the amount");
    }
  }

  const itemDescription = (openItemId: string) =>
    itemsById.get(openItemId)?.description ??
    primitives.ledger.openItems.find((item) => item.id === openItemId)?.description ??
    "";

  function run(steps: Step[], vars: Vars) {
    for (const step of steps) {
      switch (step.step) {
        case "when":
          if (holds(step.cond, (path) => resolve(path, vars))) run(step.then, vars);
          break;

        case "forEach":
          for (const row of (resolve(step.path, vars) as unknown[] | undefined) ?? []) {
            run(step.do, { ...vars, [step.as]: row });
          }
          break;

        case "charge": {
          const partyId = String(evaluate(step.party, vars));
          const lookups = step.price ? [step.price].flat() : [];
          let rule: PriceRow | undefined;
          for (const lookup of lookups) rule ??= tryPriceRule(lookup, vars);
          const grossCents = cents(step.amount, vars) ?? rule?.grossAmountCents;
          const commercial =
            step.routing === "commercial" ||
            (step.routing === "by_role" && fiscal(partyId).pricingRole === "non_member");
          const incomeAccountCode =
            (commercial && rule?.commercialAccountCode) || rule?.defaultAccountCode || text(step.incomeAccount, vars);
          if (grossCents === undefined) {
            throw new PriceNotFoundError(
              `No price or amount resolved for "${lookups[0]?.tag ?? recipe.recipeId}" on ${date}`,
            );
          }
          if (!incomeAccountCode) {
            throw new Error(`Recipe ${recipe.recipeId}: the charge lacks an account`);
          }
          const shares = (rule ? sharesOf(rule) : []).map((share) => ({ ...share, partyId: sharePartyId(share) }));
          const isCost = (share: PriceShare) => accountsByCode.get(share.accountCode)?.type === "expense";
          const descVars = rule && vars.price === undefined ? { ...vars, price: rule } : vars;
          const description = describe(step.description, descVars);
          const dimensions = { boatId: text(step.boat, vars), courseId: text(step.course, vars) };
          lastCharge = primitives.charge({
            ...dimensions,
            partyId,
            description,
            grossCents,
            commercial,
            incomeAccountCode,
            vatRateBps: Number(optional(step.vatRate, vars) ?? rule?.commercialVatRateBps ?? 0),
            shares: commercial ? [] : shares.filter((share) => !isCost(share)),
            dueDate: text(step.dueDate, vars),
            externalRef: text(step.externalRef, vars),
          });
          charges.push(lastCharge);
          // Their part is fixed: what is charged, or whether it is ever paid, does not change it.
          for (const cost of shares.filter(isCost)) {
            primitives.accrual({
              ...dimensions,
              partyId: cost.partyId,
              // Whose it is, so the partner's invoice can be ticked off person by person.
              description: `${description} – ${fiscal(partyId).party.displayName}`,
              amountCents: cost.amountCents,
              expenseAccountCode: cost.accountCode,
              payableAccountCode: ACCOUNT.payablesSuppliers,
              nature: commercial ? "commercial" : undefined,
            });
          }
          totals.chargedCents += grossCents;
          break;
        }

        case "payment_received": {
          const partyId = String(evaluate(step.party, vars));
          const method = text(step.method, vars) as PaymentMethod | undefined;
          const wanted = cents(step.amount, vars);
          const settlements =
            step.counter === "receivables"
              ? settle(step.settle, { partyId, direction: "receivable" }, wanted, vars)
              : [];
          assertConsumed(step.settle);
          const [first, ...others] = settlements;
          if (others.some((settlement) => settlement.controlAccountCode !== first?.controlAccountCode)) {
            throw new MixedReceivablesError();
          }
          const amountCents = wanted ?? total(settlements);
          // Nothing left to collect, e.g. receivables fully netted against instructor payables.
          if (amountCents === 0) break;
          if (!method) throw new PaymentMethodRequiredError();
          const externalRef = text(step.externalRef, vars);
          const payer = optional(step.payer, vars) as Payer | undefined;
          const credited = primitives.paymentReceived({
            partyId,
            amountCents,
            method,
            feeCents: cents(step.fee, vars),
            counter: step.counter,
            settlements,
            // What settles nothing stays as credit beside what it settles, or on the payer's own side.
            unallocatedAccountCode:
              first?.controlAccountCode ??
              (fiscal(partyId).pricingRole === "non_member"
                ? ACCOUNT.receivablesCommercial
                : ACCOUNT.receivablesInstitutional),
            boatId: text(step.boat, vars),
            externalRef,
          });
          totals.receivedCents += amountCents;
          paymentMeta = { method, ...(payer ? { payer } : {}), ...(externalRef ? { externalRef } : {}) };

          const institutionalCents = credited.get(ACCOUNT.receivablesInstitutional) ?? 0;
          if (step.receipt && step.counter === "receivables" && institutionalCents > 0) {
            if (receipt) throw new Error(`Recipe ${recipe.recipeId}: an operation issues at most one receipt`);
            const lines = settlements
              .filter((settlement) => settlement.controlAccountCode === ACCOUNT.receivablesInstitutional)
              .map(({ openItemId, amountCents: paid }) => ({
                description: itemDescription(openItemId),
                amountCents: paid,
              }));
            const advance = institutionalCents - lines.reduce((sum, line) => sum + line.amountCents, 0);
            if (advance > 0) lines.push({ description: context.profile.receipt.advanceLine, amountCents: advance });
            receipt = { beneficiaryPartyId: partyId, method, lines, ...(payer ? { payer } : {}) };
          }
          break;
        }

        case "accrual": {
          const rule = step.price ? priceRule(step.price, vars) : undefined;
          const amountCents = cents(step.amount, vars) ?? rule?.grossAmountCents;
          const expenseAccountCode = text(step.expenseAccount, vars) ?? rule?.defaultAccountCode;
          const payableAccountCode = step.payableAccount ?? rule?.payableAccountCode;
          if (amountCents === undefined || !expenseAccountCode || !payableAccountCode) {
            throw new Error(`Recipe ${recipe.recipeId}: the accrual lacks an amount or an account`);
          }
          primitives.accrual({
            partyId: String(evaluate(step.party, vars)),
            description: describe(step.description, vars),
            amountCents,
            expenseAccountCode,
            payableAccountCode,
            nature: text(step.nature, vars) as FiscalNature | undefined,
            boatId: text(step.boat, vars),
            externalRef: text(step.externalRef, vars),
          });
          break;
        }

        case "payment_made": {
          const partyId = text(step.party, vars);
          const method = text(step.method, vars) as PaymentMethod | undefined;
          const counterAccountCode = String(evaluate(step.counterAccount, vars));
          const wanted = cents(step.amount, vars);
          const settlements = partyId
            ? settle(
                step.settle,
                { partyId, direction: "payable", controlAccountCode: counterAccountCode },
                wanted,
                vars,
              )
            : [];
          const amountCents = wanted ?? total(settlements);
          // Nothing left to pay, e.g. a payable that was netted in full.
          if (amountCents === 0) break;
          if (!method) throw new PaymentMethodRequiredError();
          const externalRef = text(step.externalRef, vars);
          primitives.paymentMade({
            partyId,
            amountCents,
            method,
            counterAccountCode,
            settlements,
            nature: text(step.nature, vars) as FiscalNature | undefined,
            boatId: text(step.boat, vars),
            externalRef,
          });
          totals.paidCents += amountCents;
          paymentMeta ??= { method, ...(externalRef ? { externalRef } : {}) };
          break;
        }

        case "payable_reduced": {
          const partyId = String(evaluate(step.party, vars));
          const controlAccountCode = String(evaluate(step.controlAccount, vars));
          const wanted = cents(step.amount, vars);
          const settlements = settle(step.settle, { partyId, direction: "payable", controlAccountCode }, wanted, vars);
          assertConsumed(step.settle);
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
          break;
        }

        case "transfer": {
          const partyId = text(step.party, vars);
          const toAccountCode = String(evaluate(step.to, vars));
          const wanted = cents(step.amount, vars);
          const fromBudget =
            step.capToTarget && wanted === undefined && partyId && step.settleFrom && step.settleTo
              ? Math.min(
                  queueRemaining(step.settleFrom, { partyId, direction: "receivable" }, vars),
                  queueRemaining(
                    step.settleTo,
                    { partyId, direction: "payable", controlAccountCode: toAccountCode },
                    vars,
                  ),
                )
              : wanted;
          const settlementsFrom = partyId
            ? settle(step.settleFrom, { partyId, direction: "receivable" }, fromBudget, vars)
            : [];
          const amountCents = wanted ?? total(settlementsFrom);
          if (amountCents === 0) break;
          const settlementsTo = partyId
            ? settle(
                step.settleTo,
                { partyId, direction: "payable", controlAccountCode: toAccountCode },
                amountCents,
                vars,
              )
            : [];
          if (step.settleTo && total(settlementsTo) !== amountCents) {
            throw new ValidationError("The amount netted exceeds the payables it is netted against");
          }
          primitives.transfer({
            amountCents,
            fromAccountCode: String(evaluate(step.from, vars)),
            toAccountCode,
            feeCents: cents(step.fee, vars),
            kind: step.kind,
            partyId,
            settlementsFrom,
            settlementsTo,
            boatId: text(step.boat, vars),
            courseId: text(step.course, vars),
          });
          totals.movedCents += amountCents;
          break;
        }
        case "journal_line": {
          const accountCode = String(evaluate(step.account, vars));
          const side = String(evaluate(step.side, vars)) as "debit" | "credit";
          const amountCents = cents(step.amount, vars);
          if (amountCents === undefined || (side !== "debit" && side !== "credit")) {
            throw new ValidationError("A journal line needs an account, side and positive amount");
          }
          primitives.journalLine({
            accountCode,
            side,
            amountCents,
            nature: text(step.nature, vars) as FiscalNature | undefined,
            partyId: text(step.party, vars),
            boatId: text(step.boat, vars),
            courseId: text(step.course, vars),
            externalRef: text(step.externalRef, vars),
          });
          if (side === "debit") totals.movedCents += amountCents;
          break;
        }
      }
    }
  }

  function cardType(code: string) {
    const card = cardTypes.get(code);
    if (!card?.active) throw new NotFoundError(`Card type ${code} not found`);
    return card;
  }

  /** Every reference in the input must exist in this organization and be of the right kind. */
  function checkReferences(fields: Record<string, Field>, values: RecipeInput) {
    for (const [name, field] of Object.entries(fields)) {
      const value = values[name];
      if (value === undefined) continue;
      if (field.type === "party") fiscal(String(value));
      else if (field.type === "cards") (value as string[]).forEach(cardType);
      else if (field.type === "boat" && !boats.has(String(value))) throw new NotFoundError(`Boat ${value} not found`);
      else if (field.type === "course" && !courses.has(String(value))) {
        throw new NotFoundError(`Course ${value} not found`);
      } else if (field.type === "account") {
        const account = accountsByCode.get(String(value));
        const typeOk = !field.accountType || account?.type === field.accountType;
        const natureOk = !field.fiscalNature || account?.defaultFiscalNature === field.fiscalNature;
        if (!account?.active || !typeOk || !natureOk) {
          throw new ValidationError(
            `"${value}" is not a${field.fiscalNature ? ` ${field.fiscalNature}` : ""} ${field.accountType ?? "valid"} account`,
          );
        }
      } else if (field.type === "list") {
        for (const row of value as RecipeInput[]) checkReferences(field.fields, row);
      }
    }
  }

  checkReferences(recipe.fields, input);
  run(recipe.steps, {});
  if (primitives.ledger.postings.length === 0) throw new ValidationError("There is nothing to record");
  if (
    primitives.ledger.postings.length < 2 ||
    primitives.ledger.postings.reduce((sum, posting) => sum + posting.amountCents, 0) !== 0
  ) {
    throw new UnbalancedEntryError();
  }

  const effects: DomainEffect[] = (recipe.effects ?? []).flatMap((spec): DomainEffect[] => {
    if (spec.effect === "membership") {
      const seasonYear = Number(input[spec.seasonYear]);
      const paidNow = Boolean(input.paidNow);
      return (input[spec.cards] as string[]).map(cardType).map((card) => {
        const validity = computeCardValidity(card, seasonYear, date);
        return {
          type: "membership",
          id: context.newId("mem"),
          partyId: String(input[spec.party]),
          seasonYear,
          cardType: card.code,
          validFrom: validity.validFrom,
          validTo: validity.validTo,
          graceUntil: validity.graceUntil,
          status: paidNow ? "active" : "pending_payment",
          federationStatus: card.federationPartyCode ? "to_issue" : "not_applicable",
        };
      });
    }
    if (spec.effect === "enrollment") {
      const trackVal = spec.track ? input[spec.track] : undefined;
      return [
        {
          type: "enrollment",
          id: context.newId("enr"),
          partyId: String(input[spec.party]),
          courseId: String(input[spec.course]),
          track: typeof trackVal === "string" && trackVal ? trackVal : null,
          priceCents: lastCharge?.amountCents ?? null,
        },
      ];
    }
    const rows = (input[spec.participants] as RecipeInput[] | undefined) ?? [];
    return [
      {
        type: "boat_log",
        id: context.newId("log"),
        boatId: String(input[spec.boat]),
        date,
        instructorPartyId: String(input[spec.instructor]),
        participantPartyIds: rows.map((row) => String(row.party)),
        notes: String(input[spec.notes] ?? ""),
      },
    ];
  });

  // Names instead of ids, counts instead of lists: what a one-sentence confirmation needs.
  const values: OperationSummary["values"] = { ...totals };
  for (const [name, field] of Object.entries(recipe.fields)) {
    const value = input[name];
    if (value === undefined) {
      if (field.type === "list") values[name] = 0;
      continue;
    }
    if (field.type === "party") values[name] = fiscal(String(value)).party.displayName;
    else if (field.type === "boat") values[name] = boats.get(String(value))?.name ?? "";
    else if (field.type === "course") values[name] = courses.get(String(value))?.name ?? "";
    else if (field.type === "account") values[name] = accountsByCode.get(String(value))?.name ?? "";
    else if (field.type === "payer") values[name] = (value as Payer).name;
    else if (field.type === "cards") values[name] = (value as string[]).map((code) => cardType(code).name).join(" + ");
    else if (Array.isArray(value)) values[name] = value.length;
    else values[name] = value as string | number | boolean;
  }

  return {
    occurredOn: date,
    ...primitives.ledger,
    receipt,
    effects,
    priceSnapshot,
    paymentMeta,
    summary: { recipeId: recipe.recipeId, values },
  };
}
