import { describe, expect, test } from "vitest";
import { NotFoundError, ValidationError } from "../../errors.ts";
import {
  AmountBelowSharesError,
  CashLimitExceededError,
  CommercialSharesError,
  MixedReceivablesError,
  PaymentMethodRequiredError,
  PriceNotFoundError,
  UnbalancedEntryError,
} from "../errors.ts";
import { createLedger, legs } from "../fixtures.ts";
import type { PriceRow } from "../types.ts";
import { collectReferences, compileOperation } from "./compiler.ts";
import { findRecipe, RECIPES } from "./registry.ts";
import { buildInputSchema, defineRecipe } from "./schema.ts";

const date = "2026-06-10";
const outing = {
  date,
  boat: "bot_1",
  instructor: "pty_ivo",
  reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
  participants: [
    { party: "pty_anna", paidCash: true },
    { party: "pty_bruno", paidCash: false },
    { party: "pty_carla", paidCash: false },
  ],
};

test("outing: price by headcount, cash at the dock, non-members as commercial, instructor accrued", () => {
  const ledger = createLedger();
  const compiled = ledger.post("outing", outing);

  expect(legs(compiled.postings)).toEqual([
    ["1200", 5000],
    ["4030", -5000],
    ["1000", 5000],
    ["1200", -5000],
    ["1200", 5000],
    ["4030", -5000],
    // Carla is not a member: commercial customer, 22% VAT carved out.
    ["1210", 5000],
    ["4110", -4098],
    ["2030", -902],
    ["5010", 4000],
    ["2010", -4000],
  ]);
  expect(compiled.openItems.map((item) => [item.direction, item.partyId, item.description])).toEqual([
    ["receivable", "pty_anna", "Uscita in barca Barca 1 del 2026-06-10"],
    ["receivable", "pty_bruno", "Uscita in barca Barca 1 del 2026-06-10"],
    ["receivable", "pty_carla", "Uscita in barca Barca 1 del 2026-06-10"],
    ["payable", "pty_ivo", "Rimborso uscita Barca 1 del 2026-06-10"],
  ]);
  expect(compiled.allocations).toMatchObject([
    { openItemId: compiled.openItems[0]?.id, kind: "cash_payment", amountCents: 5000 },
  ]);
  expect(compiled.effects).toMatchObject([
    {
      type: "boat_log",
      boatId: "bot_1",
      instructorPartyId: "pty_ivo",
      participantPartyIds: ["pty_anna", "pty_bruno", "pty_carla"],
    },
  ]);
  expect(compiled.receipt).toBeNull();
  expect(compiled.priceSnapshot).toEqual([
    {
      code: "USCITA-2026-3",
      name: "Uscita in barca 2026, 3 persone a bordo",
      facts: { headcount: "3" },
      grossAmountCents: 5000,
    },
    {
      code: "RIMBORSO-USCITA-2026-SCUOLA",
      name: "Uscita scuola",
      facts: {},
      grossAmountCents: 4000,
    },
  ]);
  expect(compiled.summary).toEqual({
    recipeId: "outing",
    values: {
      date,
      boat: "Barca 1",
      instructor: "Ivo Istruttore",
      reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
      participants: 3,
      chargedCents: 15_000,
      receivedCents: 5000,
      paidCents: 0,
      movedCents: 0,
    },
  });
});

test("an override replaces the list price for that participant only", () => {
  const compiled = createLedger().post("outing", {
    ...outing,
    participants: [
      { party: "pty_anna", paidCash: false, overrideAmount: 2000, overrideReason: "Prova" },
      { party: "pty_bruno", paidCash: false },
    ],
  });
  expect(compiled.openItems.slice(0, 2).map((item) => item.originalAmountCents)).toEqual([2000, 7500]);
});

test("membership: composable cards charge full fee to 4010 (federation debt accrues at issuance), and paying on the spot issues a multi-line receipt", () => {
  const compiled = createLedger().post("membership", {
    member: "pty_anna",
    date,
    seasonYear: 2026,
    cards: ["CLUB", "UISP", "FIV"],
    paidNow: true,
    paymentMethod: "bank_transfer",
    payer: { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" },
  });

  expect(legs(compiled.postings)).toEqual([
    ["1200", 2000],
    ["4010", -2000],
    ["1200", 3000],
    ["4010", -3000],
    ["1200", 3000],
    ["4010", -3000],
    ["1010", 8000],
    ["1200", -8000],
  ]);
  expect(compiled.receipt).toEqual({
    beneficiaryPartyId: "pty_anna",
    method: "bank_transfer",
    payer: { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" },
    lines: [
      { description: "Tessera Club 2026", amountCents: 2000 },
      { description: "Tessera UISP 2026", amountCents: 3000 },
      { description: "Tessera FIV 2026", amountCents: 3000 },
    ],
  });
  expect(compiled.effects.map((effect) => (effect.type === "membership" ? effect.cardType : null))).toEqual([
    "CLUB",
    "UISP",
    "FIV",
  ]);
  expect(compiled.summary.values.cards).toBe("Club + UISP + FIV");
});

test("membership: a card the club does not sell, or no longer does, is refused", () => {
  const card = { member: "pty_anna", date, seasonYear: 2026, paidNow: false };
  expect(() => createLedger().post("membership", { ...card, cards: ["PLATINUM"] })).toThrow(/PLATINUM not found/);
  expect(() => createLedger().post("membership", { ...card, cards: ["CLUB", "GOLD"] })).toThrow(/GOLD not found/);
});

test("member_payment: settles the oldest charges first and keeps the rest as credit", () => {
  const ledger = createLedger();
  ledger.post("outing", outing);
  ledger.post("outing", {
    ...outing,
    date: "2026-06-12",
    participants: [{ party: "pty_bruno", paidCash: false }],
  });
  const payment = {
    party: "pty_bruno",
    date: "2026-06-20",
    amountCents: 6000,
    method: "pos_card",
    providerFeeCents: 90,
  };
  const compiled = ledger.post("member_payment", payment);

  expect(legs(compiled.postings)).toEqual([
    ["1030", 5910],
    ["5060", 90],
    ["1200", -6000],
  ]);
  const [first, second] = ledger.itemsOf("pty_bruno");
  expect(compiled.allocations.map((row) => [row.openItemId, row.kind, row.amountCents])).toEqual([
    [first?.id, "pos_payment", 5000],
    [second?.id, "pos_payment", 1000],
  ]);

  // Paying more than is owed: everything open is settled, the rest is an advance on the receipt.
  const overpaid = ledger.post("member_payment", {
    ...payment,
    amountCents: 20_000,
    method: "bank_transfer",
    providerFeeCents: undefined,
  });
  expect(overpaid.receipt?.lines).toEqual([
    { description: "Uscita in barca Barca 1 del 2026-06-12", amountCents: 14_000 },
    { description: "Acconto su quote e attività", amountCents: 6000 },
  ]);
});

test("member_payment: explicit allocations must fit the amount, the item and the party", () => {
  const ledger = createLedger();
  ledger.post("outing", outing);
  const [bruno] = ledger.itemsOf("pty_bruno");
  const [anna] = ledger.itemsOf("pty_anna");
  const [carla] = ledger.itemsOf("pty_carla");
  const pay = (allocations: unknown, amountCents = 3000) =>
    ledger.post("member_payment", { party: "pty_bruno", date, amountCents, method: "cash", allocations });

  expect(() => pay([{ openItemId: bruno?.id, amountCents: 4000 }])).toThrow(ValidationError);
  expect(() => pay([{ openItemId: bruno?.id, amountCents: 6000 }], 9000)).toThrow(ValidationError);
  // Carla's charge is not Bruno's to pay; Anna's is settled already.
  expect(() => pay([{ openItemId: carla?.id, amountCents: 1000 }])).toThrow(ValidationError);
  expect(() => pay([{ openItemId: anna?.id, amountCents: 1000 }])).toThrow(NotFoundError);
  expect(() => pay([{ openItemId: "oit_missing", amountCents: 1000 }])).toThrow(NotFoundError);
  expect(pay([{ openItemId: bruno?.id, amountCents: 2000 }]).allocations).toMatchObject([{ amountCents: 2000 }]);
  expect(() => pay([], 100_000)).toThrow(CashLimitExceededError);
});

test("instructor_payment: what the instructor owes is netted, only the rest is paid out", () => {
  const ledger = createLedger();
  ledger.post("outing", outing);
  ledger.post("outing", { ...outing, date: "2026-06-11" });
  // The instructor took a boat out privately: €75 owed to the school.
  ledger.post("boat_rental", { party: "pty_ivo", boat: "bot_4", date });
  const [payable1, payable2, rental] = ledger.itemsOf("pty_ivo");

  const compiled = ledger.post("instructor_payment", {
    instructor: "pty_ivo",
    date: "2026-06-30",
    apAllocations: [
      { openItemId: payable1?.id, amountCents: 4000 },
      { openItemId: payable2?.id, amountCents: 4000 },
    ],
    arNettingAllocations: [{ openItemId: rental?.id, amountCents: 5000 }],
    method: "bank_transfer",
  });

  expect(legs(compiled.postings)).toEqual([
    ["2010", 5000],
    ["1200", -5000],
    ["2010", 3000],
    ["1010", -3000],
  ]);
  expect(compiled.allocations.map((row) => [row.openItemId, row.kind, row.amountCents])).toEqual([
    [rental?.id, "netting", 5000],
    [payable1?.id, "netting", 4000],
    [payable2?.id, "netting", 1000],
    [payable2?.id, "bank_payment", 3000],
  ]);
  expect(rental).toMatchObject({ originalAmountCents: 7500, allocatedCents: 5000 });

  // Netting more than the payables being settled nets what overlaps and collects the rest.
  ledger.post("outing", { ...outing, date: "2026-07-01" });
  const payable3 = ledger.itemsOf("pty_ivo").at(-1);
  const twoWay = ledger.post("instructor_payment", {
    instructor: "pty_ivo",
    date: "2026-07-02",
    apAllocations: [{ openItemId: payable3?.id, amountCents: 1 }],
    arNettingAllocations: [{ openItemId: rental?.id, amountCents: 2500 }],
    method: "cash",
  });
  expect(legs(twoWay.postings)).toEqual([
    ["2010", 1],
    ["1200", -1],
    ["1000", 2499],
    ["1200", -2499],
  ]);
});

test("references must exist, and a missing price is an error", () => {
  const ledger = createLedger();
  const enrol = { member: "pty_anna", course: "crs_missing", date };
  expect(() => ledger.post("course_enrollment", enrol)).toThrow(NotFoundError);
  expect(() => ledger.post("outing", { ...outing, boat: "bot_missing" })).toThrow(NotFoundError);
  expect(() => ledger.post("outing", { ...outing, instructor: "pty_missing" })).toThrow(NotFoundError);
  // An income account is not an expense category.
  expect(() => ledger.post("expense", { ...expense, expenseAccountCode: "4010" })).toThrow(ValidationError);
  // A slip of the finger in the year: the books could never show it again.
  expect(() => ledger.post("expense", { ...expense, date: "2206-06-10" })).toThrow(/Date out of range/);

  const rental = findRecipe("boat_rental");
  if (!rental) throw new Error("missing recipe");
  const unpriced = { ...ledger.context(), prices: [] };
  expect(() => compileOperation(rental, { party: "pty_anna", boat: "bot_4", date }, unpriced)).toThrow(
    PriceNotFoundError,
  );
});

const expense = {
  date,
  expenseAccountCode: "5040",
  amountCents: 12_000,
  fiscalNature: "institutional",
  paidNow: true,
  paymentMethod: "bank_transfer",
  notes: "Vernice antivegetativa",
};

/** One valid input per recipe, posted in this order against one ledger. */
const scenarios: [recipeId: string, input: Record<string, unknown>, expected: (string | number)[][]][] = [
  [
    "membership",
    { member: "pty_bruno", date, seasonYear: 2026, cards: ["CLUB"], paidNow: false },
    [
      ["1200", 2000],
      ["4010", -2000],
    ],
  ],
  [
    "course_enrollment",
    { member: "pty_anna", course: "crs_patente", variant: "oltre", date },
    [
      ["1200", 55_000],
      ["4020", -55_000],
    ],
  ],
  [
    "member_payment",
    { party: "pty_anna", date, amountCents: 30_000, method: "check" },
    [
      ["1010", 30_000],
      ["1200", -30_000],
    ],
  ],
  [
    "outing",
    {
      ...outing,
      boat: "bot_4",
      reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
      participants: [{ party: "pty_bruno", paidCash: true }],
    },
    [
      ["1200", 15_000],
      ["4030", -15_000],
      ["1000", 15_000],
      ["1200", -15_000],
      ["5010", 6000],
      ["2010", -6000],
    ],
  ],
  [
    "boat_rental",
    { party: "pty_carla", boat: "bot_4", date, depositCents: 20_000, depositMethod: "cash" },
    [
      ["1210", 18_300],
      ["4110", -15_000],
      ["2030", -3300],
      ["1000", 20_000],
      ["2050", -20_000],
    ],
  ],
  [
    "expense",
    { ...expense, boat: "bot_1" },
    [
      ["5040", 12_000],
      ["1010", -12_000],
    ],
  ],
  [
    "expense",
    { ...expense, paidNow: false, paymentMethod: undefined, supplier: "pty_cantiere", invoiceRef: "FT 12" },
    [
      ["5040", 12_000],
      ["2020", -12_000],
    ],
  ],
  [
    "commercial_sale",
    {
      customer: "pty_cantiere",
      date,
      description: "Team building",
      totalCents: 122_000,
      incomeAccountCode: "4110",
      paidNow: false,
    },
    [
      ["1210", 122_000],
      ["4110", -100_000],
      ["2030", -22_000],
    ],
  ],
  [
    "supplier_payment",
    { supplier: "pty_cantiere", date, apAllocations: "payables of pty_cantiere", method: "bank_transfer" },
    [
      ["2020", 12_000],
      ["1010", -12_000],
    ],
  ],
  [
    "expense",
    { ...expense, paidNow: false, paymentMethod: undefined, supplier: "pty_cantiere" },
    [
      ["5040", 12_000],
      ["2020", -12_000],
    ],
  ],
  [
    "supplier_reduction",
    { supplier: "pty_cantiere", date, reductions: "payables of pty_cantiere", reason: "Fattura più bassa" },
    [
      ["2020", 12_000],
      ["5040", -12_000],
    ],
  ],
  [
    "instructor_payment",
    { instructor: "pty_ivo", date, apAllocations: "payables of pty_ivo", method: "cash" },
    [
      ["2010", 6000],
      ["1000", -6000],
    ],
  ],
  [
    "cash_deposit",
    { date, amountCents: 20_000 },
    [
      ["1010", 20_000],
      ["1000", -20_000],
    ],
  ],
  [
    "member_refund",
    {
      party: "pty_bruno",
      date,
      incomeAccountCode: "4030",
      amountCents: 5000,
      refundNow: true,
      method: "cash",
      reason: "Maltempo",
    },
    [
      ["4030", 5000],
      ["1200", -5000],
      ["1200", 5000],
      ["1000", -5000],
    ],
  ],
  [
    "member_refund",
    { party: "pty_bruno", date, incomeAccountCode: "4010", amountCents: 500, refundNow: false, reason: "Sconto" },
    [
      ["4010", 500],
      ["1200", -500],
    ],
  ],
  [
    "card_payout",
    { date, provider: "satispay", grossCents: 10_000, batchFeeCents: 150 },
    [
      ["1010", 9850],
      ["5060", 150],
      ["1030", -10_000],
    ],
  ],
  [
    "deposit_release",
    {
      party: "pty_carla",
      boat: "bot_4",
      date,
      returnCents: 15_000,
      forfeitCents: 5000,
      method: "cash",
      reason: "Graffio",
    },
    [
      ["2050", 15_000],
      ["1000", -15_000],
      ["2050", 5000],
      ["4220", -5000],
    ],
  ],
  [
    "federation_remittance",
    { federation: "pty_uisp", date, amountCents: 1200, notes: "Primo trimestre" },
    [
      ["2040", 1200],
      ["1010", -1200],
    ],
  ],
  [
    "write_off",
    { party: "pty_bruno", date, openItems: "receivables of pty_bruno", boardResolutionRef: "CD 3/2026" },
    [
      ["5090", 1500],
      ["1200", -1500],
    ],
  ],
  [
    "manual_entry",
    {
      date,
      narration: "Rettifica cassa",
      lines: [
        { accountCode: "5050", side: "debit", amountCents: 1000 },
        { accountCode: "1000", side: "credit", amountCents: 1000 },
      ],
    },
    [
      ["5050", 1000],
      ["1000", -1000],
    ],
  ],
  [
    "opening_balances",
    {
      date,
      lines: [
        { party: "pty_anna", balance: "owes_us", amountCents: 25_000, accountCode: "4020", description: "Patente" },
        {
          party: "pty_carla",
          balance: "owes_us",
          amountCents: 12_200,
          accountCode: "4120",
          vatRateBps: "2200",
          description: "Fattura 12",
        },
        { party: "pty_anna", balance: "paid_ahead", amountCents: 5000, description: "Acconto" },
        // A company's is beside its invoices, not among the members'.
        { party: "pty_cantiere", balance: "paid_ahead", amountCents: 700, description: "Acconto" },
        { party: "pty_ivo", balance: "we_owe", amountCents: 8000, accountCode: "5010", description: "Rimborso" },
        { party: "pty_cantiere", balance: "we_owe", amountCents: 3500, accountCode: "5040", description: "Fattura 88" },
        { party: "pty_uisp", balance: "we_owe", amountCents: 1200, accountCode: "2040", description: "Tessere" },
      ],
    },
    // Equity on the other side of each: no income, no cost and no VAT a second time.
    [
      ["1200", 25_000],
      ["3000", -25_000],
      ["1210", 12_200],
      ["3000", -12_200],
      ["1200", -5000],
      ["3000", 5000],
      ["1210", -700],
      ["3000", 700],
      ["2010", -8000],
      ["3000", 8000],
      ["2020", -3500],
      ["3000", 3500],
      ["2040", -1200],
      ["3000", 1200],
    ],
  ],
  [
    "issue_federation_card",
    {
      party: "pty_anna",
      federation: "pty_uisp",
      date,
      membershipId: "mem_1",
      issuancePrice: "EMISSIONE-UISP-D-2026",
      externalCardNumber: "UISP-D-99",
    },
    [
      ["5030", 2000],
      ["2040", -2000],
    ],
  ],
  [
    "outing_grant_adjustment",
    {
      party: "pty_anna",
      date,
      course: "crs_patente",
      removals: [{ bucket: "nytec", revokeUnusedCount: 2, convertUsedCount: 2, unitValueCents: 5000 }],
      reason: "Cambio a patente solo motore",
    },
    [
      ["1200", 10_000],
      ["4030", -10_000],
    ],
  ],
];

test("every recipe compiles into the postings its definition promises, each step balanced", () => {
  const ledger = createLedger();
  const open = (partyId: string, direction: string) =>
    ledger
      .itemsOf(partyId)
      .filter((item) => item.direction === direction && item.allocatedCents < item.originalAmountCents);

  for (const [recipeId, template, expected] of scenarios) {
    // Placeholders stand for whatever is open on the party when the scenario runs.
    const input = Object.fromEntries(
      Object.entries(template).map(([name, value]) => {
        const [kind, partyId] = typeof value === "string" ? value.split(" of ") : [];
        if (kind === "payables" && partyId) {
          return [
            name,
            open(partyId, "payable").map((item) => ({ openItemId: item.id, amountCents: item.originalAmountCents })),
          ];
        }
        if (kind === "receivables" && partyId) return [name, open(partyId, "receivable").map((item) => item.id)];
        return [name, value];
      }),
    );
    const compiled = ledger.post(recipeId, input);
    expect(legs(compiled.postings), recipeId).toEqual(expected);
    for (const step of new Set(compiled.postings.map((posting) => posting.stepIndex))) {
      const group = compiled.postings.filter((posting) => posting.stepIndex === step);
      expect(
        group.reduce((total, posting) => total + posting.amountCents, 0),
        `${recipeId} step ${step}`,
      ).toBe(0);
    }
  }
  expect(new Set(scenarios.map(([recipeId]) => recipeId))).toEqual(new Set(RECIPES.map((recipe) => recipe.recipeId)));
});

test.each([
  ["no account", { balance: "owes_us" }, "income account"],
  ["a cost as what is owed to the club", { balance: "owes_us", accountCode: "5040" }, "income account"],
  ["a commercial debt that says nothing of VAT", { balance: "owes_us", accountCode: "4120" }, "VAT rate"],
  ["income as what the club owes", { balance: "we_owe", accountCode: "4010" }, "expense account"],
])("opening_balances refuses %s", (_, line, message) => {
  const lines = [{ party: "pty_anna", amountCents: 1000, description: "Quota 2025", ...line }];
  expect(() => createLedger().post("opening_balances", { date, lines })).toThrow(message);
});

test("input schemas are derived from the fields: conditions, lists and uniqueness", () => {
  const parse = (recipeId: string, input: unknown) => {
    const recipe = findRecipe(recipeId);
    if (!recipe) throw new Error(`Unknown recipe ${recipeId}`);
    return buildInputSchema(recipe).safeParse(input).success;
  };
  const membership = { member: "pty_anna", date, seasonYear: 2026, cards: ["FIV"], paidNow: false };

  expect(parse("membership", membership)).toBe(true);
  // Paying now needs a method.
  expect(parse("membership", { ...membership, paidNow: true })).toBe(false);
  expect(parse("membership", { ...membership, paidNow: true, paymentMethod: "cash" })).toBe(true);
  expect(parse("membership", { ...membership, cards: ["FIV", "FIV"] })).toBe(false);
  expect(parse("membership", { ...membership, cards: [] })).toBe(false);
  expect(parse("membership", { ...membership, date: "10/06/2026" })).toBe(false);

  expect(parse("outing", outing)).toBe(true);
  // Zero students are allowed (e.g. company team building).
  expect(parse("outing", { ...outing, participants: [] })).toBe(true);
  const tooMany = Array.from({ length: 51 }, (_, n) => ({ party: `pty_${n}`, paidCash: false }));
  expect(parse("outing", { ...outing, participants: tooMany })).toBe(false);
  const twice = [outing.participants[0], outing.participants[0]];
  expect(parse("outing", { ...outing, participants: twice })).toBe(false);
  // Override reason is optional ("not the data police").
  expect(
    parse("outing", { ...outing, participants: [{ party: "pty_anna", paidCash: false, overrideAmount: 100 }] }),
  ).toBe(true);

  // An unpaid expense needs to know who is owed.
  expect(parse("expense", expense)).toBe(true);
  expect(parse("expense", { ...expense, paidNow: false })).toBe(false);
  expect(parse("expense", { ...expense, amountCents: 12.5 })).toBe(false);
  expect(parse("expense", { ...expense, paymentMethod: "stripe" })).toBe(false);
});

test("post knows its input from its fields", () => {
  const base = { recipeId: "typed", version: 1, category: "member_ops" } as const;
  const party = { type: "party" } as const;
  // Never run: the typecheck fails if one of these mistakes stops being an error.
  // @ts-expect-error there is no such field
  defineRecipe({ ...base, fields: { party }, post: ({ parti }, book) => void book.party(parti) });
  const maybe = { party, name: { type: "text", when: { path: "party" } } } as const;
  // @ts-expect-error a field with a condition may be missing
  defineRecipe({ ...base, fields: maybe, post: ({ name }, book) => void book.party(name) });
  const method = { type: "enum", options: ["cash", "gold"] } as const;
  // @ts-expect-error the ledger knows no such method
  defineRecipe({ ...base, fields: { party, method }, post: (input, book) => book.receive(input) });
  expect.assertions(0);
});

test("references are collected through lists, and overrides are noticed", () => {
  const recipe = findRecipe("outing");
  if (!recipe) throw new Error("missing recipe");
  const found = collectReferences(recipe.fields, outing);
  expect([...found.partyIds]).toEqual(["pty_ivo", "pty_anna", "pty_bruno", "pty_carla"]);
  expect([...found.boatIds]).toEqual(["bot_1"]);
  expect(found.override).toBe(false);
  const overridden = {
    ...outing,
    participants: [{ party: "pty_anna", paidCash: false, overrideAmount: 100, overrideReason: "x" }],
  };
  expect(collectReferences(recipe.fields, overridden).override).toBe(true);
});

test("the registry holds each recipe once", () => {
  const ids = RECIPES.map((recipe) => recipe.recipeId);
  expect(new Set(ids).size).toBe(ids.length);
});

const sale = {
  customer: "pty_carla",
  date,
  description: "Settimana vela scuola media",
  totalCents: 61_000,
  incomeAccountCode: "4110",
  paidNow: false,
};

test("commercial_sale: a sale on commercial receivables, VAT carved out, due date on the invoice", () => {
  const ledger = createLedger();
  const unpaid = ledger.post("commercial_sale", { ...sale, dueDate: "2026-07-10", invoiceRef: "FT 7" });
  expect(legs(unpaid.postings)).toEqual([
    ["1210", 61_000],
    ["4110", -50_000],
    ["2030", -11_000],
  ]);
  expect(unpaid.openItems).toMatchObject([
    { direction: "receivable", dueDate: "2026-07-10", description: "Settimana vela scuola media" },
  ]);
  expect(unpaid.postings.every((posting) => posting.externalRef === "FT 7")).toBe(true);

  // Paid at once, VAT exempt, by a member: still commercial, still no receipt.
  const paid = ledger.post("commercial_sale", {
    ...sale,
    customer: "pty_anna",
    incomeAccountCode: "4120",
    vatRateBps: "0",
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  expect(legs(paid.postings)).toEqual([
    ["1210", 61_000],
    ["4120", -61_000],
    ["1010", 61_000],
    ["1210", -61_000],
  ]);
  expect(paid.receipt).toBeNull();

  // Institutional income is not for sale.
  expect(() => ledger.post("commercial_sale", { ...sale, incomeAccountCode: "4030" })).toThrow(ValidationError);
});

test("member_payment settles one side at a time: a commercial invoice is collected without a receipt", () => {
  const ledger = createLedger();
  ledger.post("membership", {
    member: "pty_anna",
    date,
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: false,
  });
  ledger.post("commercial_sale", { ...sale, customer: "pty_anna", date: "2026-06-11" });
  const [abCard, uispCard, invoice] = ledger.itemsOf("pty_anna");
  const collect = (allocations: { openItemId: string | undefined; amountCents: number }[], amountCents: number) =>
    ledger.post("member_payment", { party: "pty_anna", date, amountCents, method: "bank_transfer", allocations });

  expect(() =>
    collect(
      [
        { openItemId: abCard?.id, amountCents: 2000 },
        { openItemId: invoice?.id, amountCents: 61_000 },
      ],
      63_000,
    ),
  ).toThrow(MixedReceivablesError);

  // The invoice alone; what is paid on top stays as credit beside it, on the commercial side.
  const commercial = collect([{ openItemId: invoice?.id, amountCents: 61_000 }], 61_500);
  expect(legs(commercial.postings)).toEqual([
    ["1010", 61_500],
    ["1210", -61_500],
  ]);
  expect(commercial.receipt).toBeNull();

  // Without allocations: the oldest debt's side only, here both membership cards, with their receipt.
  const membership = ledger.post("member_payment", { party: "pty_anna", date, amountCents: 5000, method: "cash" });
  expect(legs(membership.postings)).toEqual([
    ["1000", 5000],
    ["1200", -5000],
  ]);
  expect(membership.allocations).toMatchObject([
    { openItemId: abCard?.id, amountCents: 2000 },
    { openItemId: uispCard?.id, amountCents: 3000 },
  ]);
  expect(membership.receipt?.lines).toEqual([
    { description: "Tessera Club 2026", amountCents: 2000 },
    { description: "Tessera UISP 2026", amountCents: 3000 },
  ]);
});

describe("what an enrolment costs", () => {
  const recipe = findRecipe("course_enrollment");
  if (!recipe) throw new Error("missing recipe");
  const context = createLedger().context();
  const price = (code: string, grossAmountCents: number, tags: string[], conditions = {}): PriceRow => {
    const [some] = context.prices;
    if (!some) throw new Error("missing price");
    const row = { ...some, id: `prc_${code}`, code, name: code, grossAmountCents, defaultAccountCode: "4030" };
    return { ...row, splitsJson: null, tagsJson: JSON.stringify(tags), conditionsJson: JSON.stringify(conditions) };
  };
  const enrol = (input: object, course: object = {}, prices: PriceRow[] = []) =>
    compileOperation(
      recipe,
      { member: "pty_anna", course: "crs_base", date, ...input },
      {
        ...context,
        prices: [...context.prices, ...prices],
        courses: context.courses.map((row) => (row.id === "crs_base" ? { ...row, ...course } : row)),
      },
    );
  const sunday = { variants: [{ code: "sun", name: "Sunday", priceCode: "SUNDAY" }] };

  test("the course's own price, unless an amount was typed on the course", () => {
    const plain = enrol({});
    expect(legs(plain.postings)).toEqual([
      ["1200", 25_000],
      ["4030", -25_000],
    ]);
    expect(plain.openItems[0]).toMatchObject({ description: "Corso vela base" });
    expect(plain.priceSnapshot).toEqual([
      { code: "VELA-BASE-2026", name: "Corso vela base 2026", facts: { role: "member" }, grossAmountCents: 25_000 },
    ]);
    expect(legs(enrol({}, { defaultPriceCents: 22_000 }).postings)).toEqual([
      ["1200", 22_000],
      ["4030", -22_000],
    ]);
    expect(() => enrol({}, { defaultPriceCode: null })).toThrow(PriceNotFoundError);
  });

  test("the price linked to the variant, before anything the course says", () => {
    const ext = enrol({ course: "crs_patente", variant: "oltre" });
    expect(legs(ext.postings)).toEqual([
      ["1200", 55_000],
      ["4020", -55_000],
    ]);
    expect(ext.effects).toMatchObject([{ type: "enrollment", variant: "oltre", priceCents: 55_000 }]);
    expect(
      enrol({ variant: "sun" }, { ...sunday, defaultPriceCents: 22_000 }, [price("SUNDAY", 12_000, ["corso"])])
        .openItems[0]?.originalAmountCents,
    ).toBe(12_000);
    expect(() => enrol({ course: "crs_patente", variant: "not_a_variant" })).toThrow(ValidationError);
  });

  test("a linked price is the one charged, whatever its tags and whatever other price names the variant", () => {
    const prices = [
      price("SUNDAY", 12_000, ["domenica"]),
      price("OTHER", 15_000, ["corso", "vela"], { variant: "sun" }),
    ];
    expect(enrol({ variant: "sun" }, sunday, prices).openItems[0]?.originalAmountCents).toBe(12_000);
    expect(enrol({}, { defaultPriceCode: "SUNDAY" }, prices).openItems[0]?.originalAmountCents).toBe(12_000);
  });

  test("a linked price that does not apply is an error, never quietly the course's own", () => {
    const retired = { ...price("SUNDAY", 12_000, ["corso"]), retiredOn: date };
    expect(() => enrol({ variant: "sun" }, sunday)).toThrow(PriceNotFoundError);
    expect(() => enrol({ variant: "sun" }, sunday, [retired])).toThrow(PriceNotFoundError);
    // The instructors' price is for instructors only.
    const staff = [price("SUNDAY", 12_000, ["corso"], { role: "instructor" })];
    expect(() => enrol({ variant: "sun" }, sunday, staff)).toThrow(PriceNotFoundError);
    const instructor = enrol({ variant: "sun", member: "pty_ivo" }, sunday, staff);
    expect(instructor.openItems[0]?.originalAmountCents).toBe(12_000);
    // What the club pays instructors is not what it charges for a course.
    const paid = { ...price("SUNDAY", 12_000, ["corso"]), defaultAccountCode: "5010" };
    expect(() => enrol({ variant: "sun" }, sunday, [paid])).toThrow(ValidationError);
    // An amount agreed with that person needs no price.
    expect(legs(enrol({ variant: "sun", overrideAmount: 9000 }, sunday).postings)).toEqual([
      ["1200", 9000],
      ["4030", -9000],
    ]);
  });
});

describe("a supplier's share of a price is a cost", () => {
  const share = { accountCode: "5070", partyId: "pty_cantiere", amountCents: 25_000 };
  const sharing = (code: string, shares: object[]) => (price: PriceRow) =>
    price.code === code ? { ...price, splitsJson: JSON.stringify(shares) } : price;
  const compile = (recipeId: string, input: Record<string, unknown>, code: string, shares: object[] = [share]) => {
    const recipe = findRecipe(recipeId);
    if (!recipe) throw new Error("missing recipe");
    const context = createLedger().context();
    return compileOperation(recipe, input, { ...context, prices: context.prices.map(sharing(code, shares)) });
  };
  const enrolment = { member: "pty_anna", course: "crs_patente", variant: "oltre", date };

  test("the whole price stays income, and the partner is owed for that student", () => {
    const federation = { accountCode: "2040", partyCode: "UISP", amountCents: 1000 };
    const compiled = compile("course_enrollment", enrolment, "PAT-2026-OLTRE", [federation, share]);
    expect(legs(compiled.postings)).toEqual([
      ["1200", 55_000],
      ["4020", -54_000],
      ["2040", -1000],
      ["5070", 25_000],
      ["2020", -25_000],
    ]);
    expect(compiled.postings.find((posting) => posting.accountId === "acc_5070")).toMatchObject({
      partyId: "pty_cantiere",
      courseId: "crs_patente",
      fiscalNature: "institutional",
    });
    expect(compiled.openItems.map((item) => [item.direction, item.partyId, item.description])).toEqual([
      ["receivable", "pty_anna", "Patente nautica"],
      ["payable", "pty_cantiere", "Patente nautica – Anna Verdi"],
    ]);
  });

  test("a discount is the club's to bear, even below what the partner costs", () => {
    const discounted = { ...enrolment, overrideAmount: 10_000 };
    expect(legs(compile("course_enrollment", discounted, "PAT-2026-OLTRE").postings)).toEqual([
      ["1200", 10_000],
      ["4020", -10_000],
      ["5070", 25_000],
      ["2020", -25_000],
    ]);
  });

  test("a sale to a non-member costs the same, on the commercial side", () => {
    const compiled = compile("boat_rental", { party: "pty_carla", boat: "bot_4", date }, "NOLEGGIO-2026-NON-SOCI");
    expect(legs(compiled.postings)).toEqual([
      ["1210", 18_300],
      ["4110", -15_000],
      ["2030", -3300],
      ["5070", 25_000],
      ["2020", -25_000],
    ]);
    expect(compiled.postings.find((posting) => posting.accountId === "acc_5070")).toMatchObject({
      fiscalNature: "commercial",
      boatId: "bot_4",
    });
  });
});

test("supplier_reduction: what is owed shrinks, and the expense behind it where it was booked", () => {
  const ledger = createLedger();
  ledger.post("expense", {
    ...expense,
    paidNow: false,
    paymentMethod: undefined,
    supplier: "pty_cantiere",
    fiscalNature: "commercial",
    boat: "bot_1",
  });
  const [bill] = ledger.itemsOf("pty_cantiere");
  const reduce = (picked: number, amountCents?: number) =>
    ledger.post("supplier_reduction", {
      supplier: "pty_cantiere",
      date,
      reductions: [{ openItemId: bill?.id, amountCents: picked }],
      amountCents,
      reason: "Fattura più bassa",
    });
  const compiled = reduce(5000);
  expect(legs(compiled.postings)).toEqual([
    ["2020", 5000],
    ["5040", -5000],
  ]);
  expect(compiled.postings[1]).toMatchObject({ fiscalNature: "commercial", boatId: "bot_1", partyId: "pty_cantiere" });
  expect(compiled.allocations).toMatchObject([{ openItemId: bill?.id, kind: "credit_note", amountCents: 5000 }]);
  expect(compiled.summary.values).toMatchObject({ movedCents: 5000, paidCents: 0 });
  // No more than is still owed, and an amount that is exactly what was picked.
  expect(() => reduce(7001)).toThrow(ValidationError);
  for (const amountCents of [2999, 3001]) expect(() => reduce(3000, amountCents)).toThrow(ValidationError);
  expect(legs(reduce(7000).postings)).toEqual([
    ["2020", 7000],
    ["5040", -7000],
  ]);
});

describe("an enrolment charges one price, shares included", () => {
  const recipe = findRecipe("course_enrollment");
  if (!recipe) throw new Error("missing recipe");
  const context = createLedger().context();
  const shared = (code: string, amountCents: number) =>
    context.prices.map((price) =>
      price.code === code
        ? { ...price, splitsJson: JSON.stringify([{ accountCode: "2040", partyCode: "UISP", amountCents }]) }
        : price,
    );
  const enrol = (input: object, prices = shared("PAT-2026-OLTRE", 20_000), courses = context.courses) =>
    compileOperation(
      recipe,
      { member: "pty_anna", course: "crs_patente", date, ...input },
      { ...context, prices, courses },
    );
  const split = (total: number) => [
    ["1200", total],
    ["4020", 20_000 - total],
    ["2040", -20_000],
  ];

  test("at the full price", () => {
    expect(legs(enrol({ variant: "oltre" }).postings)).toEqual(split(55_000));
  });

  test("a discount comes out of what the club keeps, down to nothing but never below", () => {
    const discounted = (overrideAmount: number) => enrol({ variant: "oltre", overrideAmount });
    expect(legs(discounted(50_000).postings)).toEqual(split(50_000));
    expect(discounted(50_000).priceSnapshot).toMatchObject([{ code: "PAT-2026-OLTRE", grossAmountCents: 55_000 }]);
    expect(legs(discounted(20_000).postings)).toEqual([
      ["1200", 20_000],
      ["2040", -20_000],
    ]);
    expect(() => discounted(19_999)).toThrow(AmountBelowSharesError);
  });

  test("a course with an amount of its own keeps the shares of its default price", () => {
    const courses = context.courses.map((course) => ({ ...course, defaultPriceCents: 22_000 }));
    expect(legs(enrol({ course: "crs_base" }, shared("VELA-BASE-2026", 5000), courses).postings)).toEqual([
      ["1200", 22_000],
      ["4030", -17_000],
      ["2040", -5000],
    ]);
  });
});

test("outing: optional reimbursement allows volunteer outings without instructor accrual", () => {
  const compiled = createLedger().post("outing", {
    date,
    boat: "bot_1",
    instructor: "pty_ivo",
    participants: [{ party: "pty_anna", paidCash: false }],
  });
  expect(legs(compiled.postings)).toEqual([
    ["1200", 15_000],
    ["4030", -15_000],
  ]);
});

test("a course paid in two halves: the same first one for everyone, then the one chosen later", () => {
  const ledger = createLedger();
  const enrol = (extra: object) =>
    ledger.post("course_enrollment", { member: "pty_anna", course: "crs_patente", date, ...extra });
  const first = enrol({});
  expect(first.openItems.map((item) => item.originalAmountCents)).toEqual([45_000]);
  // Each asks for the outings: whether they were already granted is for the database to say.
  expect(first.effects).toMatchObject([
    {
      type: "enrollment",
      variant: null,
      outingGrants: [
        { bucket: "nytec", count: 4, faceValueCents: 5000 },
        { bucket: "clochard", count: 1, faceValueCents: 7500 },
      ],
    },
  ]);
  expect(enrol({ variant: "entro" }).openItems.map((item) => item.originalAmountCents)).toEqual([25_000]);
  expect(enrol({ variant: "oltre" }).openItems.map((item) => item.originalAmountCents)).toEqual([55_000]);
});

test("outing: whoever comes on an included one is aboard for the price of the others, and owes nothing", () => {
  const participants = [
    { party: "pty_anna", creditBucket: "nytec" },
    { party: "pty_bruno", paidCash: false },
  ];
  const compiled = createLedger().post("outing", { ...outing, participants });
  expect(legs(compiled.postings)).toEqual([
    // Two aboard: the price for two.
    ["1200", 7500],
    ["4030", -7500],
    ["5010", 4000],
    ["2010", -4000],
  ]);
  expect(compiled.effects).toMatchObject([
    {
      type: "boat_log",
      participantPartyIds: ["pty_anna", "pty_bruno"],
      creditUses: [{ partyId: "pty_anna", bucket: "nytec" }],
    },
  ]);
  expect(compiled.summary.values).toMatchObject({ participants: 2, included: 1 });
  expect(() =>
    createLedger().post("outing", {
      ...outing,
      participants: [{ party: "pty_anna", creditBucket: "nytec", overrideAmount: 1000 }],
    }),
  ).toThrow(ValidationError);
});

test("outing: member-only parking charges 1200/4220 without VAT and rejects non-members", () => {
  const compiled = createLedger().post("outing", {
    ...outing,
    participants: [{ party: "pty_anna", creditBucket: "nytec", parked: true }],
  });
  expect(legs(compiled.postings)).toEqual([
    ["1200", 500],
    ["4220", -500],
    ["5010", 4000],
    ["2010", -4000],
  ]);
  expect(compiled.effects).toMatchObject([
    { type: "boat_log", parkedPartyIds: ["pty_anna"], creditUses: [{ partyId: "pty_anna", bucket: "nytec" }] },
  ]);
  expect(() =>
    createLedger().post("outing", { ...outing, participants: [{ party: "pty_carla", parked: true }] }),
  ).toThrow(ValidationError);
});

test("outing_grant_adjustment: revoking only unused credits emits zero postings and adjustment effects", () => {
  const compiled = createLedger().post("outing_grant_adjustment", {
    party: "pty_anna",
    date,
    course: "crs_patente",
    removals: [{ bucket: "nytec", revokeUnusedCount: 4, convertUsedCount: 0 }],
    reason: "Passaggio a patente solo motore prima delle uscite",
  });
  expect(compiled.postings).toEqual([]);
  expect(compiled.effects).toEqual([
    {
      type: "outing_credit_adjustment",
      kind: "revoke",
      partyId: "pty_anna",
      courseId: "crs_patente",
      enrollmentId: null,
      bucket: "nytec",
      count: 4,
    },
  ]);
});

test("member_refund: supports optional course dimension, enrollment cancellation and credit revocation", () => {
  const compiled = createLedger().post("member_refund", {
    party: "pty_anna",
    date,
    incomeAccountCode: "4020",
    amountCents: 20_000,
    course: "crs_patente",
    enrollmentId: "enr_1",
    cancelEnrollment: true,
    creditRevocations: [{ bucket: "nytec", count: 2, course: "crs_patente", enrollmentId: "enr_1" }],
    refundNow: false,
    reason: "Rinuncia parziale corso",
  });
  expect(legs(compiled.postings)).toEqual([
    ["4020", 20_000],
    ["1200", -20_000],
  ]);
  expect(compiled.effects).toEqual([
    { type: "cancel_enrollment", enrollmentId: "enr_1", partyId: "pty_anna" },
    {
      type: "outing_credit_adjustment",
      kind: "revoke",
      partyId: "pty_anna",
      courseId: "crs_patente",
      enrollmentId: "enr_1",
      bucket: "nytec",
      count: 2,
    },
  ]);
});

test("outing: zero students allowed (team building) with instructor fee override", () => {
  const compiled = createLedger().post("outing", {
    date,
    boat: "bot_1",
    instructor: "pty_ivo",
    reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
    reimbursementOverride: 7500,
    participants: [],
    notes: "Team building azienda",
  });
  expect(legs(compiled.postings)).toEqual([
    ["5010", 7500],
    ["2010", -7500],
  ]);
  expect(compiled.effects).toMatchObject([
    { type: "boat_log", boatId: "bot_1", instructorPartyId: "pty_ivo", participantPartyIds: [] },
  ]);
  expect(compiled.summary.values.participants).toBe(0);
});

test("manual_entry rejects unbalanced entries", () => {
  const ledger = createLedger();
  expect(() =>
    ledger.post("manual_entry", {
      date,
      narration: "Sbilanciata",
      lines: [
        { accountCode: "5050", side: "debit", amountCents: 1000 },
        { accountCode: "1000", side: "credit", amountCents: 900 },
      ],
    }),
  ).toThrow(UnbalancedEntryError);
});

test("instructor_payment: partial netting, and a pure netting that pays nothing out needs no method", () => {
  const ledger = createLedger();
  ledger.post("course_enrollment", {
    member: "pty_ivo",
    course: "crs_patente",
    variant: "oltre",
    date,
  });
  // The school boat out on a cruise: the rate follows the outing, not the boat.
  ledger.post("outing", {
    ...outing,
    reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
    participants: [{ party: "pty_anna", paidCash: true }],
  });
  const [course, lesson] = ledger.itemsOf("pty_ivo");

  const netted = ledger.post("instructor_payment", {
    instructor: "pty_ivo",
    date,
    apAllocations: [{ openItemId: lesson?.id, amountCents: 6000 }],
    arNettingAllocations: [{ openItemId: course?.id, amountCents: 6000 }],
  });
  expect(legs(netted.postings)).toEqual([
    ["2010", 6000],
    ["1200", -6000],
  ]);
  expect(netted.allocations).toMatchObject([
    { openItemId: course?.id, kind: "netting", amountCents: 6000 },
    { openItemId: lesson?.id, kind: "netting", amountCents: 6000 },
  ]);
  // The course stays open for the rest.
  expect(course && course.originalAmountCents - course.allocatedCents).toBe(49_000);

  ledger.post("outing", {
    ...outing,
    reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
    participants: [{ party: "pty_bruno", paidCash: true }],
  });
  const second = ledger.itemsOf("pty_ivo").at(-1);
  expect(() =>
    ledger.post("instructor_payment", {
      instructor: "pty_ivo",
      date,
      apAllocations: [{ openItemId: second?.id, amountCents: 6000 }],
    }),
  ).toThrow(PaymentMethodRequiredError);
});

test("a refund cannot go against commercial income: its VAT would stay owed", () => {
  const refund = { party: "pty_carla", date, amountCents: 18_300, refundNow: false, reason: "Annullato" };
  expect(() => createLedger().post("member_refund", { ...refund, incomeAccountCode: "4110" })).toThrow(ValidationError);
});

test("a federation's share is booked for a member, and never turned into income for a non-member", () => {
  const { context } = createLedger();
  const rental = findRecipe("boat_rental");
  if (!rental) throw new Error("boat_rental is gone");
  const splitsJson = JSON.stringify([{ accountCode: "2040", partyId: "pty_uisp", amountCents: 1000 }]);
  const shared = { ...context(), prices: context().prices.map((price) => ({ ...price, splitsJson })) };
  const rent = (party: string) => compileOperation(rental, { party, boat: "bot_4", date }, shared);

  expect(legs(rent("pty_anna").postings)).toContainEqual(["2040", -1000]);
  expect(() => rent("pty_carla")).toThrow(CommercialSharesError);
});
