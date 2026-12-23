import { ValidationError } from "../../errors.ts";
import { ACCOUNT, OUTGOING_METHODS } from "../primitives.ts";
import { PAYMENT_METHODS } from "../types.ts";
import { type Cond, defineRecipe, type Field, type Recipe } from "./schema.ts";

// Every operation a person or an agent can record, each in its current form only: what is posted
// never reads its recipe again. Raise `version` when a change means a saved draft can no longer be
// approved as it is: whoever approves it is then asked to open it and save it again.
//
// Prices live in the database (`bk_prices`): a recipe names the tag it draws from, and the facts
// a price's conditions are matched against.

const date = { type: "date" } as const satisfies Field;
const party = { type: "party" } as const satisfies Field;
const boat = { type: "boat" } as const satisfies Field;
const money = { type: "money" } as const satisfies Field;
const text = { type: "text" } as const satisfies Field;
const optionalText = { type: "text", optional: true } as const satisfies Field;
const instructor = { type: "party", tag: "instructor" } as const satisfies Field;
const supplier = { type: "party", tag: "supplier" } as const satisfies Field;
const paymentMethod = { type: "enum", options: PAYMENT_METHODS } as const satisfies Field;
const outgoingMethod = { type: "enum", options: OUTGOING_METHODS } as const satisfies Field;
const override = {
  overrideAmount: { type: "money", override: true, optional: true },
  overrideReason: { type: "text", optional: true, when: { path: "overrideAmount" } },
} as const satisfies Record<string, Field>;

const is = (path: string, value: boolean): Cond => ({ path, is: value });

/** Every recipe, in the order the dashboard shows them. */
export const RECIPES: readonly Recipe[] = [
  defineRecipe({
    recipeId: "membership",
    version: 1,
    category: "member_ops",
    fields: {
      member: party,
      date,
      seasonYear: { type: "int", min: 2000, max: 2100 },
      // Cards of one season are bought together or added later.
      cards: { type: "cards", price: { tag: "tessera", condition: "cardType" } },
      paidNow: { type: "boolean" },
      paymentMethod: { ...paymentMethod, when: is("paidNow", true) },
      payer: { type: "payer", optional: true, when: is("paidNow", true) },
    },
    post({ member, cards, paidNow, paymentMethod, payer }, book) {
      const charges = cards.map((cardType) => {
        const price = book.price("tessera", { cardType });
        return book.charge({ party: member, price, routing: "institutional", description: price.name });
      });
      if (paidNow) book.receive({ party: member, method: paymentMethod, settles: charges, receipt: true, payer });
    },
    effects: [{ effect: "membership", party: "member", seasonYear: "seasonYear", cards: "cards" }],
    rules: [{ rule: "unique_membership", party: "member", seasonYear: "seasonYear", cards: "cards" }],
  }),

  // Any course, with optional tenant-configured variants and credit notes; who holds no card is only pointed out.
  defineRecipe({
    recipeId: "course_enrollment",
    version: 1,
    module: "activity:courses",
    category: "member_ops",
    fields: {
      member: party,
      course: { type: "course" },
      variant: { type: "course_variant", course: "course", optional: true, prominent: true },
      price: { type: "price", tag: "corso", optional: true, prominent: true },
      date,
      overrideAmount: { ...override.overrideAmount, prominent: true },
      overrideReason: override.overrideReason,
      includedCreditCents: { type: "money", optional: true, prominent: true },
    },
    post({ member, course, variant, price: code, overrideAmount, includedCreditCents }, book) {
      const { name, priceTag, defaultAccountCode, defaultPriceCents, defaultPriceCode, variants, pricingTiers } =
        book.course(course);
      const tag = priceTag ?? "corso";
      const facts = { role: book.party(member).pricingRole, variant };
      const byCode = (priceCode: string | null | undefined) =>
        priceCode ? (book.findPrice(tag, facts, priceCode) ?? book.findPrice("corso", facts, priceCode)) : undefined;
      const variantPriceCode = variant ? variants.find((v) => v.code === variant)?.priceCode : undefined;
      const times = book.timesCharged(member, course);
      const tier = pricingTiers.findLast(({ afterEnrollments }) => times >= afterEnrollments);
      // One price says it all (amount, account, shares) whatever is charged in the end: the one picked,
      // else the variant's (explicit condition or linked priceCode), else the tier someone who came
      // back has reached, else the course's own.
      const picked = code ? (book.findPrice(tag, facts, code) ?? book.price("corso", facts, code)) : undefined;
      const byVariant =
        !picked && variant
          ? (book.findPrice(tag, { variant }, undefined, { requireCondition: "variant" }) ?? byCode(variantPriceCode))
          : undefined;
      const chosen = picked ?? byVariant;
      const price =
        chosen ?? (defaultPriceCents === null ? byCode(tier?.priceCode) : undefined) ?? byCode(defaultPriceCode);
      const account = price?.defaultAccountCode ?? defaultAccountCode ?? undefined;
      book.charge({
        party: member,
        price,
        amountCents: overrideAmount ?? (chosen ? chosen.grossAmountCents : (defaultPriceCents ?? undefined)),
        incomeAccount: account,
        routing: "institutional",
        description: name,
        course,
      });
      // Included credit (e.g. outings bundled into a course) stays with the member as credit.
      if (includedCreditCents) {
        if (!account) throw new ValidationError("Course lacks an income account");
        book.transfer({
          from: ACCOUNT.receivablesInstitutional,
          to: account,
          amountCents: includedCreditCents,
          kind: "credit_note",
          party: member,
          course,
        });
      }
    },
    effects: [{ effect: "enrollment", party: "member", course: "course", variant: "variant" }],
    rules: [{ rule: "active_membership", party: "member" }],
  }),

  defineRecipe({
    recipeId: "member_payment",
    version: 1,
    category: "member_ops",
    fields: {
      party,
      date,
      amountCents: money,
      method: paymentMethod,
      providerFeeCents: { type: "money", optional: true },
      payer: { type: "payer", optional: true },
      allocations: { type: "allocations", party: "party", direction: "receivable", optional: true },
      externalRef: optionalText,
    },
    post({ party, amountCents, method, providerFeeCents, payer, allocations, externalRef }, book) {
      book.receive({
        party,
        method,
        amountCents,
        feeCents: providerFeeCents,
        // Whatever the allocations leave over stays on the member as credit.
        settles: allocations ? book.claims(allocations) : book.oldestFirst(party),
        receipt: true,
        payer,
        externalRef,
      });
    },
  }),

  defineRecipe({
    recipeId: "outing",
    version: 1,
    module: "activity:sailing",
    category: "outing",
    ownerField: "instructor",
    fields: {
      date,
      boat,
      instructor,
      // Optional instructor reimbursement: some clubs run volunteer outings without one.
      reimbursement: { type: "price", tag: "rimborso-uscita", optional: true, prominent: true },
      reimbursementOverride: {
        type: "money",
        override: true,
        optional: true,
        prominent: true,
        when: { path: "reimbursement" },
      },
      // Nobody on board is fine: a company's team building is billed apart.
      participants: {
        type: "list",
        min: 0,
        max: 50,
        uniqueBy: "party",
        optional: true,
        prominent: true,
        fields: { party, paidCash: { type: "boolean" }, ...override },
      },
      notes: optionalText,
    },
    post({ date, boat, instructor, reimbursement, reimbursementOverride, participants = [] }, book) {
      const outing = `${book.boat(boat).name} del ${date}`;
      for (const { party, paidCash, overrideAmount } of participants) {
        const charge = book.charge({
          party,
          price: book.price("uscita", { headcount: participants.length }),
          amountCents: overrideAmount,
          routing: "by_role",
          description: `Uscita in barca ${outing}`,
          boat,
        });
        // No receipt: an outing has multiple payers, a receipt exactly one beneficiary.
        if (paidCash) book.receive({ party, method: "cash", settles: [charge] });
      }
      if (reimbursement) {
        book.accrue({
          party: instructor,
          price: book.price("rimborso-uscita", {}, reimbursement),
          amountCents: reimbursementOverride,
          description: `Rimborso uscita ${outing}`,
          boat,
        });
      }
    },
    effects: [
      { effect: "boat_log", boat: "boat", instructor: "instructor", participants: "participants", notes: "notes" },
    ],
  }),

  defineRecipe({
    recipeId: "boat_rental",
    version: 1,
    module: "activity:sailing",
    category: "member_ops",
    fields: {
      party,
      boat,
      date,
      ...override,
      depositCents: { type: "money", optional: true },
      depositMethod: { ...paymentMethod, when: { path: "depositCents" } },
    },
    post({ party, boat, date, overrideAmount, depositCents, depositMethod }, book) {
      book.charge({
        party,
        price: book.price("noleggio", { role: book.party(party).pricingRole }),
        amountCents: overrideAmount,
        routing: "by_role",
        description: `Noleggio barca ${book.boat(boat).name} del ${date}`,
        boat,
      });
      // A security deposit is held, not earned: it goes to 2050 and never onto a receipt.
      if (depositCents) {
        book.receive({ party, method: depositMethod, amountCents: depositCents, counter: "deposit", boat });
      }
    },
  }),

  defineRecipe({
    recipeId: "expense",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      supplier: { ...supplier, requiredWhen: is("paidNow", false) },
      expenseAccountCode: { type: "account", accountType: "expense" },
      amountCents: money,
      fiscalNature: { type: "enum", options: ["institutional", "commercial"] },
      boat: { type: "boat", optional: true },
      paidNow: { type: "boolean" },
      paymentMethod: { ...outgoingMethod, when: is("paidNow", true) },
      invoiceRef: optionalText,
      notes: text,
    },
    post({ supplier, expenseAccountCode, paidNow, paymentMethod, notes, ...input }, book) {
      const expense = {
        party: supplier,
        amountCents: input.amountCents,
        nature: input.fiscalNature,
        boat: input.boat,
        externalRef: input.invoiceRef,
      };
      if (paidNow) book.pay({ ...expense, method: paymentMethod, counterAccount: expenseAccountCode });
      else {
        book.accrue({
          ...expense,
          description: notes,
          expenseAccount: expenseAccountCode,
          payableAccount: ACCOUNT.payablesSuppliers,
        });
      }
    },
  }),

  // Team building, a school's sailing week, a sponsorship: a sale, whoever the customer is.
  defineRecipe({
    recipeId: "commercial_sale",
    version: 1,
    category: "treasury_ops",
    fields: {
      customer: { type: "party", tag: "customer" },
      date,
      description: text,
      totalCents: money,
      incomeAccountCode: { type: "account", accountType: "income", fiscalNature: "commercial" },
      vatRateBps: { type: "enum", options: ["2200", "1000", "500", "400", "0"], optional: true },
      dueDate: { type: "date", optional: true },
      paidNow: { type: "boolean" },
      paymentMethod: { ...paymentMethod, when: is("paidNow", true) },
      boat: { type: "boat", optional: true },
      invoiceRef: optionalText,
    },
    post({ customer, description, totalCents, vatRateBps = "2200", dueDate, boat, invoiceRef, ...input }, book) {
      const charge = book.charge({
        party: customer,
        amountCents: totalCents,
        incomeAccount: input.incomeAccountCode,
        vatRateBps: Number(vatRateBps),
        routing: "commercial",
        description,
        dueDate,
        boat,
        externalRef: invoiceRef,
      });
      // No receipt: a commercial sale is invoiced, not receipted.
      if (input.paidNow) {
        book.receive({ party: customer, method: input.paymentMethod, settles: [charge], externalRef: invoiceRef });
      }
    },
  }),

  defineRecipe({
    recipeId: "instructor_payment",
    version: 1,
    category: "treasury_ops",
    fields: {
      instructor,
      date,
      apAllocations: {
        type: "allocations",
        party: "instructor",
        direction: "payable",
        controlAccount: ACCOUNT.payablesInstructors,
      },
      arNettingAllocations: { type: "allocations", party: "instructor", direction: "receivable", optional: true },
      // Netting may settle everything: with nothing left to pay out or collect, no method is needed.
      method: { ...outgoingMethod, optional: true, prominent: true },
    },
    post({ instructor, apAllocations, arNettingAllocations = [], method }, book) {
      // What the instructor owes is netted against what they are owed; then the rest is paid out, or
      // collected with a receipt, whichever side is left.
      const receivables = book.claims(arNettingAllocations);
      const payables = book.claims(apAllocations);
      const payableAccount = ACCOUNT.payablesInstructors;
      book.net({ party: instructor, receivables, payables, payableAccount });
      book.pay({ party: instructor, method, counterAccount: payableAccount, settles: payables });
      book.receive({ party: instructor, method, settles: receivables, receipt: true });
    },
    rules: [{ rule: "instructor_monthly_cap", party: "instructor" }],
  }),

  defineRecipe({
    recipeId: "supplier_payment",
    version: 1,
    category: "treasury_ops",
    fields: {
      supplier,
      date,
      apAllocations: {
        type: "allocations",
        party: "supplier",
        direction: "payable",
        controlAccount: ACCOUNT.payablesSuppliers,
      },
      method: outgoingMethod,
      externalRef: optionalText,
    },
    post({ supplier, apAllocations, method, externalRef }, book) {
      const settles = book.claims(apAllocations);
      book.pay({ party: supplier, method, counterAccount: ACCOUNT.payablesSuppliers, settles, externalRef });
    },
  }),

  // A student who dropped out before the partner school did anything, an invoice lower than expected.
  defineRecipe({
    recipeId: "supplier_reduction",
    version: 1,
    category: "treasury_ops",
    fields: {
      supplier,
      date,
      reductions: {
        type: "allocations",
        party: "supplier",
        direction: "payable",
        controlAccount: ACCOUNT.payablesSuppliers,
        startEmpty: true,
      },
      amountCents: { type: "money", optional: true, prominent: true },
      reason: text,
    },
    post({ supplier, reductions, amountCents }, book) {
      const settles = book.claims(reductions);
      book.reduce({ party: supplier, settles, amountCents, payableAccount: ACCOUNT.payablesSuppliers });
    },
  }),

  defineRecipe({
    recipeId: "cash_deposit",
    version: 1,
    category: "treasury_ops",
    fields: { date, amountCents: money, notes: optionalText },
    post({ amountCents }, book) {
      book.transfer({ from: ACCOUNT.cash, to: ACCOUNT.bank, amountCents });
    },
  }),

  defineRecipe({
    recipeId: "member_refund",
    version: 1,
    category: "treasury_ops",
    fields: {
      party,
      date,
      // A commercial sale carries VAT, which a credit note here would leave owed: void the sale instead.
      incomeAccountCode: { type: "account", accountType: "income", fiscalNature: "institutional" },
      amountCents: money,
      refundNow: { type: "boolean" },
      method: { ...outgoingMethod, when: is("refundNow", true) },
      reason: text,
    },
    post({ party, incomeAccountCode, amountCents, refundNow, method }, book) {
      const counterAccount = ACCOUNT.receivablesInstitutional;
      const credit = { from: counterAccount, to: incomeAccountCode, amountCents, kind: "credit_note", party } as const;
      if (refundNow) {
        // The credit note creates the credit and the payment hands it back.
        book.transfer(credit);
        book.pay({ party, method, amountCents, counterAccount });
      } else {
        // The credit note lowers what the member still owes, oldest charge first.
        book.transfer({ ...credit, settles: book.oldestFirst(party) });
      }
    },
  }),

  defineRecipe({
    recipeId: "card_payout",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      provider: { type: "enum", options: ["pos_card", "satispay", "stripe"] },
      grossCents: money,
      batchFeeCents: { type: "money", optional: true },
    },
    post({ grossCents, batchFeeCents }, book) {
      book.transfer({ from: ACCOUNT.pos, to: ACCOUNT.bank, amountCents: grossCents, feeCents: batchFeeCents });
    },
  }),

  defineRecipe({
    recipeId: "deposit_release",
    version: 1,
    module: "activity:sailing",
    category: "treasury_ops",
    fields: {
      party,
      boat,
      date,
      returnCents: { type: "money", allowZero: true },
      forfeitCents: { type: "money", allowZero: true },
      method: { ...outgoingMethod, when: { path: "returnCents" } },
      reason: optionalText,
    },
    post({ party, boat, returnCents, forfeitCents, method }, book) {
      const deposits = ACCOUNT.deposits;
      if (returnCents) book.pay({ party, method, amountCents: returnCents, counterAccount: deposits, boat });
      // Keeping (part of) a deposit turns it into income.
      if (forfeitCents) {
        book.transfer({ from: ACCOUNT.otherIncome, to: deposits, amountCents: forfeitCents, party, boat });
      }
    },
    rules: [{ rule: "held_deposit", party: "party", boat: "boat", amounts: ["returnCents", "forfeitCents"] }],
  }),

  defineRecipe({
    recipeId: "federation_remittance",
    version: 1,
    module: "jurisdiction:it-asd",
    category: "treasury_ops",
    fields: { federation: { type: "party", tag: "federation" }, date, amountCents: money, notes: text },
    post({ federation, amountCents }, book) {
      const counterAccount = ACCOUNT.payablesFederations;
      book.pay({ party: federation, method: "bank_transfer", amountCents, counterAccount });
    },
  }),

  defineRecipe({
    recipeId: "write_off",
    version: 1,
    category: "treasury_ops",
    fields: { party, date, openItems: { type: "open_items", party: "party" }, boardResolutionRef: text },
    post({ party, openItems }, book) {
      const settles = book.whole(openItems);
      book.transfer({
        from: ACCOUNT.receivablesInstitutional,
        to: ACCOUNT.badDebts,
        kind: "write_off",
        party,
        settles,
      });
    },
  }),

  defineRecipe({
    recipeId: "manual_entry",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      narration: text,
      lines: {
        type: "list",
        min: 2,
        max: 30,
        fields: {
          accountCode: { type: "account" },
          side: { type: "enum", options: ["debit", "credit"] },
          amountCents: money,
          fiscalNature: { type: "enum", options: ["institutional", "commercial", "none"], optional: true },
          party: { type: "party", optional: true },
          boat: { type: "boat", optional: true },
          course: { type: "course", optional: true },
          externalRef: optionalText,
        },
      },
    },
    post({ lines }, book) {
      for (const { accountCode, fiscalNature, ...line } of lines) {
        book.line({ ...line, account: accountCode, nature: fiscalNature });
      }
    },
  }),
];

export const findRecipe = (recipeId: string) => RECIPES.find((recipe) => recipe.recipeId === recipeId);
