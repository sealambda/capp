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

// Every operation a person or an agent can record. Recipes are immutable: to change one, add the
// next `version` to `revisions`, so stored operations keep pointing at the rules they were posted under.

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
// A course's price is picked: a session, a licence, a day of a course. A price for instructors
// only (`{"role":"instructor"}`) is refused for anyone else.
const coursePrice = lookupPrice("corso", { role: pricingRole(ref("member")) }, ref("price"));

const instructorNettingStep = (capToTarget?: boolean) =>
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
      ...(capToTarget ? { capToTarget: true } : {}),
    },
  );

const instructorPayment: Recipe = {
  recipeId: "pagamento_istruttore",
  version: 1,
  category: "treasury_ops",
  fields: {
    instructor,
    date,
    apAllocations: { type: "allocations", party: "instructor", direction: "payable", controlAccount: "2010" },
    arNettingAllocations: { type: "allocations", party: "instructor", direction: "receivable", optional: true },
    method: method(OUTGOING_METHODS),
  },
  steps: [
    // What the instructor owes is netted against what they are owed; only the rest is paid out.
    instructorNettingStep(),
    {
      step: "payment_made",
      party: ref("instructor"),
      method: ref("method"),
      counterAccount: val("2010"),
      settle: { mode: "requests", path: "apAllocations" },
    },
  ],
  rules: [{ rule: "instructor_monthly_cap", party: "instructor" }],
};

const membershipPayment = {
  paidNow: { type: "boolean" as const },
  paymentMethod: method(PAYMENT_METHODS, is("paidNow", true)),
  payer: { type: "payer" as const, optional: true, when: is("paidNow", true) },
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

const outingReimbursement = {
  step: "accrual" as const,
  party: ref("instructor"),
  description: "Rimborso uscita {boat.name} del {date}",
  price: lookupPrice("rimborso-uscita", {}, ref("reimbursement")),
  boat: ref("boat"),
};

const membershipV1 = {
  recipeId: "tesseramento",
  version: 1,
  module: "jurisdiction:it-asd",
  category: "member_ops",
  fields: {
    member: party,
    date,
    seasonYear: { type: "int", min: 2000, max: 2100 },
    cardType: {
      type: "enum",
      options: ["UISP", "FIV", "NON_PRATICANTE"],
      price: { tag: "tessera", condition: "cardType" },
    },
    ...membershipPayment,
  },
  steps: [
    {
      step: "charge",
      party: ref("member"),
      price: lookupPrice("tessera", { cardType: ref("cardType") }),
      routing: "institutional",
      description: "Tessera {cardType} {seasonYear}",
    },
    when(is("paidNow", true), {
      step: "payment_received",
      party: ref("member"),
      method: ref("paymentMethod"),
      counter: "receivables",
      settle: { mode: "last_charge" },
      receipt: true,
      payer: ref("payer"),
    }),
  ],
  effects: [{ effect: "membership", party: "member", seasonYear: "seasonYear", cardType: "cardType" }],
  rules: [{ rule: "unique_membership", party: "member", seasonYear: "seasonYear" }],
} satisfies Recipe;

const courseEnrollmentV1 = {
  recipeId: "iscrizione_corso_patente",
  version: 1,
  module: "activity:courses",
  category: "member_ops",
  fields: { member: party, course: { type: "course" }, price: { type: "price", tag: "corso" }, date, ...override },
  steps: [
    {
      step: "charge",
      party: ref("member"),
      price: coursePrice,
      amount: coalesce(ref("overrideAmount"), coursePrice),
      routing: "institutional",
      description: "{price.name}",
      course: ref("course"),
    },
  ],
  effects: [{ effect: "enrollment", party: "member", course: "course" }],
  rules: [{ rule: "active_membership", party: "member" }],
} satisfies Recipe;

const outingV1 = {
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
    participants: {
      type: "list",
      min: 1,
      max: 4,
      uniqueBy: "party",
      fields: { party, paidCash: { type: "boolean" }, ...override },
    },
    notes: optionalText,
  },
  steps: [outingParticipantLoop, outingReimbursement],
  effects: [
    { effect: "boat_log", boat: "boat", instructor: "instructor", participants: "participants", notes: "notes" },
  ],
} satisfies Recipe;

const recipes: Recipe[] = [
  membershipV1,
  // Any course, sailing as well as licence; whoever holds a membership, instructors included.
  courseEnrollmentV1,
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
  outingV1,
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

const courseEnrollmentV2 = {
  ...courseEnrollmentV1,
  version: 2,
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
    overrideAmount: { type: "money", override: true, optional: true, prominent: true },
    overrideReason: { type: "text", optional: true, when: { path: "overrideAmount" } },
  },
  steps: [
    {
      step: "charge",
      party: ref("member"),
      price: lookupPrice("corso", { role: pricingRole(ref("member")), track: ref("track") }, ref("price"), true),
      amount: coalesce(
        ref("overrideAmount"),
        lookupPrice("patente", { track: ref("track") }, undefined, true),
        lookupPrice("corso", { role: pricingRole(ref("member")), track: ref("track") }, ref("price"), true),
        ref("course.defaultPriceCents"),
      ),
      incomeAccount: ref("course.defaultAccountCode"),
      routing: "institutional",
      description: "{course.name}",
      course: ref("course"),
    },
  ],
  effects: [{ effect: "enrollment", party: "member", course: "course", track: "track" }],
  rules: [{ rule: "active_membership", party: "member", warnOnly: true }],
} satisfies Recipe;

const courseEnrollmentV3 = {
  ...courseEnrollmentV2,
  version: 3,
  fields: {
    ...courseEnrollmentV2.fields,
    includedOutingsCreditCents: { type: "money", optional: true, prominent: true },
  },
  steps: [
    ...courseEnrollmentV2.steps,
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
} satisfies Recipe;

// The one price of an enrolment: the one picked, else the track's, else the course's own.
const enrolmentFacts = { role: pricingRole(ref("member")), track: ref("track") };
const pickedPrice = lookupPrice("corso", enrolmentFacts, ref("price"), true);
const trackPrice = lookupPrice("patente", { track: ref("track") }, undefined, true);
const courseDefaultPrice = lookupPrice("corso", enrolmentFacts, ref("course.defaultPriceCode"), true);

/** Later versions of the recipes above. */
const revisions: Recipe[] = [
  // Netting may settle everything: with nothing left to pay out, no payment method is needed.
  {
    ...instructorPayment,
    version: 2,
    fields: {
      ...instructorPayment.fields,
      arNettingAllocations: {
        type: "allocations",
        party: "instructor",
        direction: "receivable",
        optional: true,
        cap: "apAllocations",
      },
      method: { ...method(OUTGOING_METHODS), optional: true, prominent: true },
    },
  },
  // Two-way net settlement: nets min(AP, AR), pays out AP surplus OR collects AR surplus (with receipt) in one entry.
  {
    ...instructorPayment,
    version: 3,
    fields: {
      ...instructorPayment.fields,
      arNettingAllocations: {
        type: "allocations",
        party: "instructor",
        direction: "receivable",
        optional: true,
      },
      method: { ...method(OUTGOING_METHODS), optional: true, prominent: true },
    },
    steps: [
      instructorNettingStep(true),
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
  },
  // Composable cards: Club (€20), UISP (+€30), FIV (+€30) can be bought together or added later.
  {
    ...membershipV1,
    version: 2,
    fields: {
      member: party,
      date,
      seasonYear: { type: "int", min: 2000, max: 2100 },
      cards: {
        type: "multi_enum",
        options: ["CLUB", "UISP", "FIV"],
        min: 1,
        price: { tag: "tessera", condition: "cardType" },
      },
      ...membershipPayment,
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
  },
  // Flexible course enrollment: supports course instance default price, Patente tracks, override, and warn-only membership check.
  courseEnrollmentV2,
  // First-class included outings credit note (e.g. €200 for 4 included outings), leaving it as member credit to apply to outings.
  courseEnrollmentV3,
  // One price says it all: amount, account and shares, whatever amount is charged in the end.
  {
    ...courseEnrollmentV3,
    version: 4,
    steps: courseEnrollmentV3.steps.map((step) =>
      step.step === "charge"
        ? {
            ...step,
            price: [pickedPrice, trackPrice, courseDefaultPrice],
            amount: coalesce(
              ref("overrideAmount"),
              pickedPrice,
              trackPrice,
              ref("course.defaultPriceCents"),
              courseDefaultPrice,
            ),
          }
        : step,
    ),
  },
  // Flexible outings: 0..12 students (e.g. bulk team building) and optional instructor fee override.
  {
    ...outingV1,
    version: 2,
    fields: {
      date,
      boat,
      instructor,
      reimbursement: { type: "price", tag: "rimborso-uscita" },
      reimbursementOverride: { type: "money", override: true, optional: true, prominent: true },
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
        ...outingReimbursement,
        amount: coalesce(ref("reimbursementOverride"), outingReimbursement.price),
      },
    ],
  },
];

/** Every version of every recipe: a draft is approved under the version it was saved with. */
const ALL: readonly Recipe[] = [...recipes, ...revisions];

/** The current version of every recipe, in the order the dashboard shows them. */
export const RECIPES: readonly Recipe[] = recipes.map((first) =>
  ALL.filter((recipe) => recipe.recipeId === first.recipeId).reduce((latest, recipe) =>
    recipe.version > latest.version ? recipe : latest,
  ),
);

/** The current version, or the one asked for. */
export const findRecipe = (recipeId: string, version?: number) =>
  (version === undefined ? RECIPES : ALL).find(
    (recipe) => recipe.recipeId === recipeId && (version === undefined || recipe.version === version),
  );
