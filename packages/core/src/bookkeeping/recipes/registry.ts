import { PATENTE_TRACK_CODES } from "../../courses.ts";
import { OUTGOING_METHODS } from "../primitives.ts";
import { PAYMENT_METHODS } from "../types.ts";
import {
  type Cond,
  coalesce,
  count,
  type Field,
  forEach,
  lookupPrice,
  pricingRole,
  type Recipe,
  ref,
  val,
  when,
} from "./schema.ts";

// Every operation a person or an agent can record, each in its current form only: what is posted
// never reads its recipe again. Raise `version` when a change means a saved draft can no longer be
// approved as it is: whoever approves it is then asked to open it and save it again.

const date: Field = { type: "date" };
const party: Field = { type: "party" };
const boat: Field = { type: "boat" };
const money: Field = { type: "money" };
const text: Field = { type: "text" };
const optionalText: Field = { type: "text", optional: true };
const instructor: Field = { type: "party", tag: "instructor" };
const supplier: Field = { type: "party", tag: "supplier" };
const method = (options: readonly string[], cond?: Cond): Field => ({
  type: "enum",
  options,
  ...(cond ? { when: cond } : {}),
});
const override = {
  overrideAmount: { type: "money", override: true, optional: true },
  overrideReason: { type: "text", optional: true, when: { path: "overrideAmount" } },
} satisfies Record<string, Field>;

const is = (path: string, value: boolean): Cond => ({ path, is: value });

// Prices live in the database (`bk_prices`): a recipe names the tag it draws from, and the facts
// a price's conditions are matched against.
const outingPrice = lookupPrice("uscita", { headcount: count("participants") });
const rentalPrice = lookupPrice("noleggio", { role: pricingRole(ref("party")) });

const instructorPayment: Recipe = {
  recipeId: "pagamento_istruttore",
  version: 1,
  category: "treasury_ops",
  fields: {
    instructor,
    date,
    apAllocations: { type: "allocations", party: "instructor", direction: "payable", controlAccount: "2010" },
    arNettingAllocations: { type: "allocations", party: "instructor", direction: "receivable", optional: true },
    // Netting may settle everything: with nothing left to pay out or collect, no method is needed.
    method: { ...method(OUTGOING_METHODS), optional: true, prominent: true },
  },
  steps: [
    // What the instructor owes is netted against what they are owed; then the rest is paid out, or
    // collected with a receipt, whichever side is left.
    when(
      { path: "arNettingAllocations" },
      {
        step: "transfer",
        from: val("1200"),
        to: val("2010"),
        kind: "netting",
        party: ref("instructor"),
        settleFrom: { mode: "requests", path: "arNettingAllocations" },
        settleTo: { mode: "requests", path: "apAllocations" },
        capToTarget: true,
      },
    ),
    {
      step: "payment_made",
      party: ref("instructor"),
      method: ref("method"),
      counterAccount: val("2010"),
      settle: { mode: "requests", path: "apAllocations" },
    },
    when(
      { path: "arNettingAllocations" },
      {
        step: "payment_received",
        party: ref("instructor"),
        method: ref("method"),
        counter: "receivables",
        settle: { mode: "requests", path: "arNettingAllocations" },
        receipt: true,
      },
    ),
  ],
  rules: [{ rule: "instructor_monthly_cap", party: "instructor" }],
};

const outingParticipantLoop = forEach(
  "participants",
  "p",
  {
    step: "charge",
    party: ref("p.party"),
    price: outingPrice,
    amount: coalesce(ref("p.overrideAmount"), outingPrice),
    routing: "by_role",
    description: "Uscita in barca {boat.name} del {date}",
    boat: ref("boat"),
  },
  // No receipt: an outing has up to 4/12 payers, a receipt exactly one beneficiary.
  when(is("p.paidCash", true), {
    step: "payment_received",
    party: ref("p.party"),
    method: val("cash"),
    counter: "receivables",
    settle: { mode: "last_charge" },
  }),
);

const reimbursementPrice = lookupPrice("rimborso-uscita", {}, ref("reimbursement"));

const membership: Recipe = {
  recipeId: "tesseramento",
  version: 1,
  module: "jurisdiction:it-asd",
  category: "member_ops",
  fields: {
    member: party,
    date,
    seasonYear: { type: "int", min: 2000, max: 2100 },
    // Cards of one season are bought together or added later.
    cards: {
      type: "multi_enum",
      options: ["CLUB", "UISP", "FIV"],
      min: 1,
      price: { tag: "tessera", condition: "cardType" },
    },
    paidNow: { type: "boolean" },
    paymentMethod: method(PAYMENT_METHODS, is("paidNow", true)),
    payer: { type: "payer", optional: true, when: is("paidNow", true) },
  },
  steps: [
    forEach("cards", "c", {
      step: "charge",
      party: ref("member"),
      price: lookupPrice("tessera", { cardType: ref("c") }),
      routing: "institutional",
      description: "{price.name}",
    }),
    when(is("paidNow", true), {
      step: "payment_received",
      party: ref("member"),
      method: ref("paymentMethod"),
      counter: "receivables",
      settle: { mode: "all_charges" },
      receipt: true,
      payer: ref("payer"),
    }),
  ],
  effects: [{ effect: "membership", party: "member", seasonYear: "seasonYear", cards: "cards" }],
  rules: [{ rule: "unique_membership", party: "member", seasonYear: "seasonYear", cards: "cards" }],
};

// The one price of an enrolment, which says it all (amount, account, shares) whatever is charged in
// the end: the one picked, else the track's, else the course's own.
const enrolmentFacts = { role: pricingRole(ref("member")), track: ref("track") };
const pickedPrice = lookupPrice("corso", enrolmentFacts, ref("price"), true);
const trackPrice = lookupPrice("patente", { track: ref("track") }, undefined, true);
const courseDefaultPrice = lookupPrice("corso", enrolmentFacts, ref("course.defaultPriceCode"), true);

/** Any course, sailing as well as licence, for anyone: who holds no card is only pointed out. */
const courseEnrollment: Recipe = {
  recipeId: "iscrizione_corso_patente",
  version: 1,
  module: "activity:courses",
  category: "member_ops",
  fields: {
    member: party,
    course: { type: "course" },
    track: {
      type: "enum",
      options: PATENTE_TRACK_CODES,
      optional: true,
      prominent: true,
      price: { tag: "patente", condition: "track" },
    },
    price: { type: "price", tag: "corso", optional: true, prominent: true },
    date,
    overrideAmount: { ...override.overrideAmount, prominent: true },
    overrideReason: override.overrideReason,
    includedOutingsCreditCents: { type: "money", optional: true, prominent: true },
  },
  steps: [
    {
      step: "charge",
      party: ref("member"),
      price: [pickedPrice, trackPrice, courseDefaultPrice],
      amount: coalesce(
        ref("overrideAmount"),
        pickedPrice,
        trackPrice,
        ref("course.defaultPriceCents"),
        courseDefaultPrice,
      ),
      incomeAccount: ref("course.defaultAccountCode"),
      routing: "institutional",
      description: "{course.name}",
      course: ref("course"),
    },
    // Outings included in the course (e.g. €200 for 4) stay with the member as credit for them.
    when(
      { path: "includedOutingsCreditCents" },
      {
        step: "transfer",
        from: val("1200"),
        to: ref("course.defaultAccountCode"),
        amount: ref("includedOutingsCreditCents"),
        kind: "credit_note",
        party: ref("member"),
        course: ref("course"),
      },
    ),
  ],
  effects: [{ effect: "enrollment", party: "member", course: "course", track: "track" }],
  rules: [{ rule: "active_membership", party: "member" }],
};

const outing: Recipe = {
  recipeId: "uscita_vela",
  version: 1,
  module: "activity:sailing",
  category: "outing",
  ownerField: "instructor",
  fields: {
    date,
    boat,
    instructor,
    // What the instructor is reimbursed depends on what the outing was, not on the boat it was on.
    reimbursement: { type: "price", tag: "rimborso-uscita" },
    reimbursementOverride: { type: "money", override: true, optional: true, prominent: true },
    // Nobody on board is fine: a company's team building is billed apart.
    participants: {
      type: "list",
      min: 0,
      max: 12,
      uniqueBy: "party",
      optional: true,
      prominent: true,
      fields: { party, paidCash: { type: "boolean" }, ...override },
    },
    notes: optionalText,
  },
  steps: [
    outingParticipantLoop,
    {
      step: "accrual",
      party: ref("instructor"),
      description: "Rimborso uscita {boat.name} del {date}",
      price: reimbursementPrice,
      amount: coalesce(ref("reimbursementOverride"), reimbursementPrice),
      boat: ref("boat"),
    },
  ],
  effects: [
    { effect: "boat_log", boat: "boat", instructor: "instructor", participants: "participants", notes: "notes" },
  ],
};

/** Every recipe, in the order the dashboard shows them. */
export const RECIPES: readonly Recipe[] = [
  membership,
  courseEnrollment,
  {
    recipeId: "incasso_socio",
    version: 1,
    category: "member_ops",
    fields: {
      party,
      date,
      amountCents: money,
      method: method(PAYMENT_METHODS),
      providerFeeCents: { type: "money", optional: true },
      payer: { type: "payer", optional: true },
      allocations: { type: "allocations", party: "party", direction: "receivable", optional: true },
      externalRef: optionalText,
    },
    steps: [
      {
        step: "payment_received",
        party: ref("party"),
        method: ref("method"),
        amount: ref("amountCents"),
        fee: ref("providerFeeCents"),
        counter: "receivables",
        // Whatever the allocations leave over stays on the member as credit.
        settle: { mode: "requests", path: "allocations", fifoDefault: true },
        receipt: true,
        payer: ref("payer"),
        externalRef: ref("externalRef"),
      },
    ],
  },
  outing,
  {
    recipeId: "noleggio_barca",
    version: 1,
    module: "activity:sailing",
    category: "member_ops",
    fields: {
      party,
      boat,
      date,
      ...override,
      depositCents: { type: "money", optional: true },
      depositMethod: method(PAYMENT_METHODS, { path: "depositCents" }),
    },
    steps: [
      {
        step: "charge",
        party: ref("party"),
        price: rentalPrice,
        amount: coalesce(ref("overrideAmount"), rentalPrice),
        routing: "by_role",
        description: "Noleggio barca {boat.name} del {date}",
        boat: ref("boat"),
      },
      // A security deposit is held, not earned: it goes to 2050 and never onto a receipt.
      when(
        { path: "depositCents" },
        {
          step: "payment_received",
          party: ref("party"),
          method: ref("depositMethod"),
          amount: ref("depositCents"),
          counter: "deposit",
          boat: ref("boat"),
        },
      ),
    ],
  },
  {
    recipeId: "spesa_generica",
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
      paymentMethod: method(OUTGOING_METHODS, is("paidNow", true)),
      invoiceRef: optionalText,
      notes: text,
    },
    steps: [
      when(is("paidNow", true), {
        step: "payment_made",
        party: ref("supplier"),
        method: ref("paymentMethod"),
        amount: ref("amountCents"),
        counterAccount: ref("expenseAccountCode"),
        nature: ref("fiscalNature"),
        boat: ref("boat"),
        externalRef: ref("invoiceRef"),
      }),
      when(is("paidNow", false), {
        step: "accrual",
        party: ref("supplier"),
        description: "{notes}",
        amount: ref("amountCents"),
        expenseAccount: ref("expenseAccountCode"),
        payableAccount: "2020",
        nature: ref("fiscalNature"),
        boat: ref("boat"),
        externalRef: ref("invoiceRef"),
      }),
    ],
  },
  {
    recipeId: "vendita_commerciale",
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
      paymentMethod: method(PAYMENT_METHODS, is("paidNow", true)),
      boat: { type: "boat", optional: true },
      invoiceRef: optionalText,
    },
    steps: [
      // Team building, a school's sailing week, a sponsorship: a sale, whoever the customer is.
      {
        step: "charge",
        party: ref("customer"),
        amount: ref("totalCents"),
        incomeAccount: ref("incomeAccountCode"),
        vatRate: coalesce(ref("vatRateBps"), val("2200")),
        routing: "commercial",
        description: "{description}",
        dueDate: ref("dueDate"),
        boat: ref("boat"),
        externalRef: ref("invoiceRef"),
      },
      // No receipt: a commercial sale is invoiced, not receipted.
      when(is("paidNow", true), {
        step: "payment_received",
        party: ref("customer"),
        method: ref("paymentMethod"),
        counter: "receivables",
        settle: { mode: "last_charge" },
        externalRef: ref("invoiceRef"),
      }),
    ],
  },
  instructorPayment,
  {
    recipeId: "pagamento_fornitore",
    version: 1,
    category: "treasury_ops",
    fields: {
      supplier,
      date,
      apAllocations: { type: "allocations", party: "supplier", direction: "payable", controlAccount: "2020" },
      method: method(OUTGOING_METHODS),
      externalRef: optionalText,
    },
    steps: [
      {
        step: "payment_made",
        party: ref("supplier"),
        method: ref("method"),
        counterAccount: val("2020"),
        settle: { mode: "requests", path: "apAllocations" },
        externalRef: ref("externalRef"),
      },
    ],
  },
  {
    // A student who dropped out before the partner school did anything, an invoice lower than expected.
    recipeId: "storno_fornitore",
    version: 1,
    category: "treasury_ops",
    fields: {
      supplier,
      date,
      reductions: {
        type: "allocations",
        party: "supplier",
        direction: "payable",
        controlAccount: "2020",
        startEmpty: true,
      },
      amountCents: { type: "money", optional: true, prominent: true },
      reason: text,
    },
    steps: [
      {
        step: "payable_reduced",
        party: ref("supplier"),
        controlAccount: val("2020"),
        amount: ref("amountCents"),
        settle: { mode: "requests", path: "reductions" },
      },
    ],
  },
  {
    recipeId: "versamento_cassa_banca",
    version: 1,
    category: "treasury_ops",
    fields: { date, amountCents: money, notes: optionalText },
    steps: [{ step: "transfer", from: val("1000"), to: val("1010"), amount: ref("amountCents") }],
  },
  {
    recipeId: "rimborso_socio",
    version: 1,
    category: "treasury_ops",
    fields: {
      party,
      date,
      incomeAccountCode: { type: "account", accountType: "income" },
      amountCents: money,
      refundNow: { type: "boolean" },
      method: method(OUTGOING_METHODS, is("refundNow", true)),
      reason: text,
    },
    steps: [
      // Not refunded: the credit note lowers what the member still owes, oldest charge first.
      when(is("refundNow", false), {
        step: "transfer",
        from: val("1200"),
        to: ref("incomeAccountCode"),
        amount: ref("amountCents"),
        kind: "credit_note",
        party: ref("party"),
        settleFrom: { mode: "fifo" },
      }),
      // Refunded: the credit note creates the credit and the payment hands it back.
      when(
        is("refundNow", true),
        {
          step: "transfer",
          from: val("1200"),
          to: ref("incomeAccountCode"),
          amount: ref("amountCents"),
          kind: "credit_note",
          party: ref("party"),
        },
        {
          step: "payment_made",
          party: ref("party"),
          method: ref("method"),
          amount: ref("amountCents"),
          counterAccount: val("1200"),
        },
      ),
    ],
  },
  {
    recipeId: "regolamento_pos",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      provider: { type: "enum", options: ["pos_card", "satispay", "stripe"] },
      grossCents: money,
      batchFeeCents: { type: "money", optional: true },
    },
    steps: [
      { step: "transfer", from: val("1030"), to: val("1010"), amount: ref("grossCents"), fee: ref("batchFeeCents") },
    ],
  },
  {
    recipeId: "gestione_cauzione",
    version: 1,
    module: "activity:sailing",
    category: "treasury_ops",
    fields: {
      party,
      boat,
      date,
      returnCents: { type: "money", allowZero: true },
      forfeitCents: { type: "money", allowZero: true },
      method: method(OUTGOING_METHODS, { path: "returnCents" }),
      reason: optionalText,
    },
    steps: [
      when(
        { path: "returnCents" },
        {
          step: "payment_made",
          party: ref("party"),
          method: ref("method"),
          amount: ref("returnCents"),
          counterAccount: val("2050"),
          boat: ref("boat"),
        },
      ),
      // Keeping (part of) a deposit turns it into income: DR 2050, CR 4220.
      when(
        { path: "forfeitCents" },
        {
          step: "transfer",
          from: val("4220"),
          to: val("2050"),
          amount: ref("forfeitCents"),
          party: ref("party"),
          boat: ref("boat"),
        },
      ),
    ],
    rules: [{ rule: "held_deposit", party: "party", boat: "boat", amounts: ["returnCents", "forfeitCents"] }],
  },
  {
    recipeId: "riversamento_tessere",
    version: 1,
    module: "jurisdiction:it-asd",
    category: "treasury_ops",
    fields: { federation: { type: "party", tag: "federation" }, date, amountCents: money, notes: text },
    steps: [
      {
        step: "payment_made",
        party: ref("federation"),
        method: val("bank_transfer"),
        amount: ref("amountCents"),
        counterAccount: val("2040"),
      },
    ],
  },
  {
    recipeId: "stralcio_credito",
    version: 1,
    category: "treasury_ops",
    fields: { party, date, openItems: { type: "open_items", party: "party" }, boardResolutionRef: text },
    steps: [
      {
        step: "transfer",
        from: val("1200"),
        to: val("5090"),
        kind: "write_off",
        party: ref("party"),
        settleFrom: { mode: "items", path: "openItems" },
      },
    ],
  },
  {
    recipeId: "scrittura_manuale",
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
    steps: [
      forEach("lines", "l", {
        step: "journal_line",
        account: ref("l.accountCode"),
        side: ref("l.side"),
        amount: ref("l.amountCents"),
        nature: ref("l.fiscalNature"),
        party: ref("l.party"),
        boat: ref("l.boat"),
        course: ref("l.course"),
        externalRef: ref("l.externalRef"),
      }),
    ],
  },
];

export const findRecipe = (recipeId: string) => RECIPES.find((recipe) => recipe.recipeId === recipeId);
