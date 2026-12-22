import { describe, expect, test } from "vitest";
import { NotFoundError, ValidationError } from "../../errors.ts";
import {
  AmountBelowSharesError,
  CashLimitExceededError,
  MixedReceivablesError,
  PaymentMethodRequiredError,
  PriceNotFoundError,
  UnbalancedEntryError,
} from "../errors.ts";
import { createLedger, legs } from "../fixtures.ts";
import type { PriceRow } from "../types.ts";
import { collectReferences, compileOperation, priceTags } from "./compiler.ts";
import { findRecipe, RECIPES } from "./registry.ts";
import { buildInputSchema } from "./schema.ts";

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

test("uscita_vela: price by headcount, cash at the dock, non-members as commercial, instructor accrued", () => {
  const ledger = createLedger();
  const compiled = ledger.post("uscita_vela", outing);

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
      name: "Rimborso istruttore 2026, uscita scuola",
      facts: {},
      grossAmountCents: 4000,
    },
  ]);
  expect(compiled.summary).toEqual({
    recipeId: "uscita_vela",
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
  const compiled = createLedger().post("uscita_vela", {
    ...outing,
    participants: [
      { party: "pty_anna", paidCash: false, overrideAmount: 2000, overrideReason: "Prova" },
      { party: "pty_bruno", paidCash: false },
    ],
  });
  expect(compiled.openItems.slice(0, 2).map((item) => item.originalAmountCents)).toEqual([2000, 7500]);
});

test("tesseramento: composable cards split federation shares, and paying on the spot issues a multi-line receipt", () => {
  const compiled = createLedger().post("tesseramento", {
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
    ["4010", -1800],
    ["2040", -1200],
    ["1200", 3000],
    ["4010", -700],
    ["2040", -2300],
    ["1010", 8000],
    ["1200", -8000],
  ]);
  expect(compiled.postings[4]?.partyId).toBe("pty_uisp");
  expect(compiled.postings[7]?.partyId).toBe("pty_fiv");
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
});

test("incasso_socio: settles the oldest charges first and keeps the rest as credit", () => {
  const ledger = createLedger();
  ledger.post("uscita_vela", outing);
  ledger.post("uscita_vela", {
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
  const compiled = ledger.post("incasso_socio", payment);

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
  const overpaid = ledger.post("incasso_socio", {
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

test("incasso_socio: explicit allocations must fit the amount, the item and the party", () => {
  const ledger = createLedger();
  ledger.post("uscita_vela", outing);
  const [bruno] = ledger.itemsOf("pty_bruno");
  const [anna] = ledger.itemsOf("pty_anna");
  const [carla] = ledger.itemsOf("pty_carla");
  const pay = (allocations: unknown, amountCents = 3000) =>
    ledger.post("incasso_socio", { party: "pty_bruno", date, amountCents, method: "cash", allocations });

  expect(() => pay([{ openItemId: bruno?.id, amountCents: 4000 }])).toThrow(ValidationError);
  expect(() => pay([{ openItemId: bruno?.id, amountCents: 6000 }], 9000)).toThrow(ValidationError);
  // Carla's charge is not Bruno's to pay; Anna's is settled already.
  expect(() => pay([{ openItemId: carla?.id, amountCents: 1000 }])).toThrow(ValidationError);
  expect(() => pay([{ openItemId: anna?.id, amountCents: 1000 }])).toThrow(NotFoundError);
  expect(() => pay([{ openItemId: "oit_missing", amountCents: 1000 }])).toThrow(NotFoundError);
  expect(pay([{ openItemId: bruno?.id, amountCents: 2000 }]).allocations).toMatchObject([{ amountCents: 2000 }]);
  expect(() => pay([], 100_000)).toThrow(CashLimitExceededError);
});

test("pagamento_istruttore: what the instructor owes is netted, only the rest is paid out", () => {
  const ledger = createLedger();
  ledger.post("uscita_vela", outing);
  ledger.post("uscita_vela", { ...outing, date: "2026-06-11" });
  // The instructor took a boat out privately: €75 owed to the school.
  ledger.post("noleggio_barca", { party: "pty_ivo", boat: "bot_4", date });
  const [payable1, payable2, rental] = ledger.itemsOf("pty_ivo");

  const compiled = ledger.post("pagamento_istruttore", {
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

  // Under v3, netting more than the payables being settled nets what overlaps and collects the rest.
  ledger.post("uscita_vela", { ...outing, date: "2026-07-01" });
  const payable3 = ledger.itemsOf("pty_ivo").at(-1);
  const twoWay = ledger.post("pagamento_istruttore", {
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
  const enrol = { member: "pty_anna", course: "crs_missing", price: "PAT-2026-ENTRO-M", date };
  expect(() => ledger.post("iscrizione_corso_patente", enrol)).toThrow(NotFoundError);
  expect(() => ledger.post("uscita_vela", { ...outing, boat: "bot_missing" })).toThrow(NotFoundError);
  expect(() => ledger.post("uscita_vela", { ...outing, instructor: "pty_missing" })).toThrow(NotFoundError);
  // An income account is not an expense category.
  expect(() => ledger.post("spesa_generica", { ...expense, expenseAccountCode: "4010" })).toThrow(ValidationError);
  // A slip of the finger in the year: the books could never show it again.
  expect(() => ledger.post("spesa_generica", { ...expense, date: "2206-06-10" })).toThrow(/Date out of range/);

  const rental = findRecipe("noleggio_barca");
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
    "tesseramento",
    { member: "pty_bruno", date, seasonYear: 2026, cards: ["CLUB"], paidNow: false },
    [
      ["1200", 2000],
      ["4010", -2000],
    ],
  ],
  [
    "iscrizione_corso_patente",
    { member: "pty_anna", course: "crs_entro", track: "entro_motore", price: "PAT-2026-ENTRO-M", date },
    [
      ["1200", 70_000],
      ["4020", -70_000],
    ],
  ],
  [
    "incasso_socio",
    { party: "pty_anna", date, amountCents: 30_000, method: "check" },
    [
      ["1010", 30_000],
      ["1200", -30_000],
    ],
  ],
  [
    "uscita_vela",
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
    "noleggio_barca",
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
    "spesa_generica",
    { ...expense, boat: "bot_1" },
    [
      ["5040", 12_000],
      ["1010", -12_000],
    ],
  ],
  [
    "spesa_generica",
    { ...expense, paidNow: false, paymentMethod: undefined, supplier: "pty_cantiere", invoiceRef: "FT 12" },
    [
      ["5040", 12_000],
      ["2020", -12_000],
    ],
  ],
  [
    "vendita_commerciale",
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
    "pagamento_fornitore",
    { supplier: "pty_cantiere", date, apAllocations: "payables of pty_cantiere", method: "bank_transfer" },
    [
      ["2020", 12_000],
      ["1010", -12_000],
    ],
  ],
  [
    "spesa_generica",
    { ...expense, paidNow: false, paymentMethod: undefined, supplier: "pty_cantiere" },
    [
      ["5040", 12_000],
      ["2020", -12_000],
    ],
  ],
  [
    "storno_fornitore",
    { supplier: "pty_cantiere", date, reductions: "payables of pty_cantiere", reason: "Fattura più bassa" },
    [
      ["2020", 12_000],
      ["5040", -12_000],
    ],
  ],
  [
    "pagamento_istruttore",
    { instructor: "pty_ivo", date, apAllocations: "payables of pty_ivo", method: "cash" },
    [
      ["2010", 6000],
      ["1000", -6000],
    ],
  ],
  [
    "versamento_cassa_banca",
    { date, amountCents: 20_000 },
    [
      ["1010", 20_000],
      ["1000", -20_000],
    ],
  ],
  [
    "rimborso_socio",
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
    "rimborso_socio",
    { party: "pty_bruno", date, incomeAccountCode: "4010", amountCents: 500, refundNow: false, reason: "Sconto" },
    [
      ["4010", 500],
      ["1200", -500],
    ],
  ],
  [
    "regolamento_pos",
    { date, provider: "satispay", grossCents: 10_000, batchFeeCents: 150 },
    [
      ["1010", 9850],
      ["5060", 150],
      ["1030", -10_000],
    ],
  ],
  [
    "gestione_cauzione",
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
    "riversamento_tessere",
    { federation: "pty_uisp", date, amountCents: 1200, notes: "Primo trimestre" },
    [
      ["2040", 1200],
      ["1010", -1200],
    ],
  ],
  [
    "stralcio_credito",
    { party: "pty_bruno", date, openItems: "receivables of pty_bruno", boardResolutionRef: "CD 3/2026" },
    [
      ["5090", 1500],
      ["1200", -1500],
    ],
  ],
  [
    "scrittura_manuale",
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

test("input schemas are derived from the fields: conditions, lists and uniqueness", () => {
  const parse = (recipeId: string, input: unknown) => {
    const recipe = findRecipe(recipeId);
    if (!recipe) throw new Error(`Unknown recipe ${recipeId}`);
    return buildInputSchema(recipe).safeParse(input).success;
  };
  const membership = { member: "pty_anna", date, seasonYear: 2026, cards: ["FIV"], paidNow: false };

  expect(parse("tesseramento", membership)).toBe(true);
  // Paying now needs a method.
  expect(parse("tesseramento", { ...membership, paidNow: true })).toBe(false);
  expect(parse("tesseramento", { ...membership, paidNow: true, paymentMethod: "cash" })).toBe(true);
  expect(parse("tesseramento", { ...membership, cards: ["GOLD"] })).toBe(false);
  expect(parse("tesseramento", { ...membership, cards: [] })).toBe(false);
  expect(parse("tesseramento", { ...membership, date: "10/06/2026" })).toBe(false);

  expect(parse("uscita_vela", outing)).toBe(true);
  // Zero students are allowed (e.g. company team building).
  expect(parse("uscita_vela", { ...outing, participants: [] })).toBe(true);
  const thirteen = Array.from({ length: 13 }, (_, n) => ({ party: `pty_${n}`, paidCash: false }));
  expect(parse("uscita_vela", { ...outing, participants: thirteen })).toBe(false);
  const twice = [outing.participants[0], outing.participants[0]];
  expect(parse("uscita_vela", { ...outing, participants: twice })).toBe(false);
  // Override reason is optional ("not the data police").
  expect(
    parse("uscita_vela", { ...outing, participants: [{ party: "pty_anna", paidCash: false, overrideAmount: 100 }] }),
  ).toBe(true);

  // An unpaid expense needs to know who is owed.
  expect(parse("spesa_generica", expense)).toBe(true);
  expect(parse("spesa_generica", { ...expense, paidNow: false })).toBe(false);
  expect(parse("spesa_generica", { ...expense, amountCents: 12.5 })).toBe(false);
  expect(parse("spesa_generica", { ...expense, paymentMethod: "stripe" })).toBe(false);
});

test("references are collected through lists, and overrides are noticed", () => {
  const recipe = findRecipe("uscita_vela");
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

test("the registry offers each recipe once, at its latest version; drafts find the version they were saved with", () => {
  const ids = RECIPES.map((recipe) => recipe.recipeId);
  expect(new Set(ids).size).toBe(ids.length);
  expect(findRecipe("pagamento_istruttore")?.version).toBe(3);
  expect(findRecipe("pagamento_istruttore", 1)?.version).toBe(1);
  expect(findRecipe("pagamento_istruttore", 2)?.version).toBe(2);
  expect(findRecipe("pagamento_istruttore", 4)).toBeUndefined();
});

const sale = {
  customer: "pty_carla",
  date,
  description: "Settimana vela scuola media",
  totalCents: 61_000,
  incomeAccountCode: "4110",
  paidNow: false,
};

test("vendita_commerciale: a sale on commercial receivables, VAT carved out, due date on the invoice", () => {
  const ledger = createLedger();
  const unpaid = ledger.post("vendita_commerciale", { ...sale, dueDate: "2026-07-10", invoiceRef: "FT 7" });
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
  const paid = ledger.post("vendita_commerciale", {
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
  expect(() => ledger.post("vendita_commerciale", { ...sale, incomeAccountCode: "4030" })).toThrow(ValidationError);
});

test("incasso_socio settles one side at a time: a commercial invoice is collected without a receipt", () => {
  const ledger = createLedger();
  ledger.post("tesseramento", {
    member: "pty_anna",
    date,
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: false,
  });
  ledger.post("vendita_commerciale", { ...sale, customer: "pty_anna", date: "2026-06-11" });
  const [abCard, uispCard, invoice] = ledger.itemsOf("pty_anna");
  const collect = (allocations: { openItemId: string | undefined; amountCents: number }[], amountCents: number) =>
    ledger.post("incasso_socio", { party: "pty_anna", date, amountCents, method: "bank_transfer", allocations });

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
  const membership = ledger.post("incasso_socio", { party: "pty_anna", date, amountCents: 5000, method: "cash" });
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

test("a course is charged at the price picked, of a course, in force on the day", () => {
  const ledger = createLedger();
  const enrol = { member: "pty_ivo", course: "crs_base", date };
  // A day of the advanced course for an instructor: whoever records it picks the price.
  const day = ledger.post("iscrizione_corso_patente", { ...enrol, price: "VELA-AVANZATO-2026-G4" });
  expect(legs(day.postings)).toEqual([
    ["1200", 5000],
    ["4030", -5000],
  ]);
  expect(day.openItems[0]).toMatchObject({ description: "Corso vela base" });
  expect(day.priceSnapshot).toEqual([
    {
      code: "VELA-AVANZATO-2026-G4",
      name: "Corso avanzato 2026, dalla 4ª giornata",
      facts: { role: "instructor" },
      grossAmountCents: 5000,
    },
  ]);
  // The instructors' price is for instructors only.
  const spinnaker = ledger.post("iscrizione_corso_patente", { ...enrol, price: "VELA-SPINNAKER-2026-IST" });
  expect(spinnaker.priceSnapshot).toMatchObject([{ grossAmountCents: 10_000 }]);
  expect(() =>
    ledger.post("iscrizione_corso_patente", { ...enrol, member: "pty_anna", price: "VELA-SPINNAKER-2026-IST" }),
  ).toThrow(PriceNotFoundError);
  // Not a course's price, not a price at all, or none at all when instance has no defaultPriceCents.
  for (const price of ["USCITA-2026-1", "NOPE"]) {
    expect(() => ledger.post("iscrizione_corso_patente", { ...enrol, price })).toThrow(PriceNotFoundError);
  }
  expect(() => ledger.post("iscrizione_corso_patente", { member: "pty_anna", course: "crs_entro", date })).toThrow(
    PriceNotFoundError,
  );
  // Nothing picked: the course's own price.
  expect(legs(ledger.post("iscrizione_corso_patente", enrol).postings)).toEqual([
    ["1200", 25_000],
    ["4030", -25_000],
  ]);
  // Patente track lookup resolves the track price automatically.
  const ext = ledger.post("iscrizione_corso_patente", {
    member: "pty_anna",
    course: "crs_entro",
    track: "ext_entro_motore_to_oltre_vela",
    date,
  });
  expect(legs(ext.postings)).toEqual([
    ["1200", 105_000],
    ["4020", -105_000],
  ]);
  expect(ext.effects).toMatchObject([
    { type: "enrollment", track: "ext_entro_motore_to_oltre_vela", priceCents: 105_000 },
  ]);
  // The course's own amount comes before the list price of its default price.
  const course = findRecipe("iscrizione_corso_patente");
  if (!course) throw new Error("missing recipe");
  const ctxWithOverride = {
    ...ledger.context(),
    courses: ledger.context().courses.map((c) => (c.id === "crs_base" ? { ...c, defaultPriceCents: 22_000 } : c)),
  };
  const fallback = compileOperation(course, enrol, ctxWithOverride);
  expect(legs(fallback.postings)).toEqual([
    ["1200", 22_000],
    ["4030", -22_000],
  ]);
  // Retired by the day of the course: explicitly asking for a retired price code fails.
  const retired = ledger.context().prices.map((price) => ({ ...price, retiredOn: date }));
  expect(() =>
    compileOperation(course, { ...enrol, price: "VELA-BASE-2026" }, { ...ledger.context(), prices: retired }),
  ).toThrow(PriceNotFoundError);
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
  const enrolment = { member: "pty_anna", course: "crs_entro", track: "entro_motore", date };

  test("the whole price stays income, and the partner is owed for that student", () => {
    const federation = { accountCode: "2040", partyCode: "UISP", amountCents: 1000 };
    const compiled = compile("iscrizione_corso_patente", enrolment, "PAT-2026-ENTRO-M", [federation, share]);
    expect(legs(compiled.postings)).toEqual([
      ["1200", 70_000],
      ["4020", -69_000],
      ["2040", -1000],
      ["5070", 25_000],
      ["2020", -25_000],
    ]);
    expect(compiled.postings.find((posting) => posting.accountId === "acc_5070")).toMatchObject({
      partyId: "pty_cantiere",
      courseId: "crs_entro",
      fiscalNature: "institutional",
    });
    expect(compiled.openItems.map((item) => [item.direction, item.partyId, item.description])).toEqual([
      ["receivable", "pty_anna", "Patente entro 12 miglia"],
      ["payable", "pty_cantiere", "Patente entro 12 miglia – Anna Verdi"],
    ]);
  });

  test("a discount is the club's to bear, even below what the partner costs", () => {
    const discounted = { ...enrolment, overrideAmount: 10_000 };
    expect(legs(compile("iscrizione_corso_patente", discounted, "PAT-2026-ENTRO-M").postings)).toEqual([
      ["1200", 10_000],
      ["4020", -10_000],
      ["5070", 25_000],
      ["2020", -25_000],
    ]);
  });

  test("a sale to a non-member costs the same, on the commercial side", () => {
    const compiled = compile("noleggio_barca", { party: "pty_carla", boat: "bot_4", date }, "NOLEGGIO-2026-NON-SOCI");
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

test("storno_fornitore: what is owed shrinks, and the expense behind it where it was booked", () => {
  const ledger = createLedger();
  ledger.post("spesa_generica", {
    ...expense,
    paidNow: false,
    paymentMethod: undefined,
    supplier: "pty_cantiere",
    fiscalNature: "commercial",
    boat: "bot_1",
  });
  const [bill] = ledger.itemsOf("pty_cantiere");
  const reduce = (picked: number, amountCents?: number) =>
    ledger.post("storno_fornitore", {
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
  const recipe = findRecipe("iscrizione_corso_patente");
  if (!recipe) throw new Error("missing recipe");
  const context = createLedger().context();
  const shared = (code: string, amountCents: number) =>
    context.prices.map((price) =>
      price.code === code
        ? { ...price, splitsJson: JSON.stringify([{ accountCode: "2040", partyCode: "UISP", amountCents }]) }
        : price,
    );
  const enrol = (input: object, prices = shared("PAT-2026-ENTRO-M", 20_000), courses = context.courses) =>
    compileOperation(
      recipe,
      { member: "pty_anna", course: "crs_entro", date, ...input },
      { ...context, prices, courses },
    );
  const split = (total: number) => [
    ["1200", total],
    ["4020", 20_000 - total],
    ["2040", -20_000],
  ];

  test("whether the price is picked or follows from the track", () => {
    expect(legs(enrol({ price: "PAT-2026-ENTRO-M", track: "entro_motore" }).postings)).toEqual(split(70_000));
    expect(legs(enrol({ track: "entro_motore" }).postings)).toEqual(split(70_000));
  });

  test("a discount comes out of what the club keeps, down to nothing but never below", () => {
    const discounted = (overrideAmount: number) => enrol({ track: "entro_motore", overrideAmount });
    expect(legs(discounted(50_000).postings)).toEqual(split(50_000));
    expect(discounted(50_000).priceSnapshot).toMatchObject([{ code: "PAT-2026-ENTRO-M", grossAmountCents: 70_000 }]);
    expect(legs(discounted(20_000).postings)).toEqual([
      ["1200", 20_000],
      ["2040", -20_000],
    ]);
    expect(() => discounted(19_999)).toThrow(AmountBelowSharesError);
  });

  test("the price picked wins over the track's: never the amount of one and the shares of the other", () => {
    const both = enrol({ price: "VELA-BASE-2026", track: "entro_motore" });
    expect(legs(both.postings)).toEqual([
      ["1200", 25_000],
      ["4030", -25_000],
    ]);
    expect(both.priceSnapshot.map((price) => price.code)).toEqual(["VELA-BASE-2026"]);
  });

  test("a course with an amount of its own keeps the shares of its default price", () => {
    const courses = context.courses.map((course) => ({ ...course, defaultPriceCents: 22_000 }));
    expect(legs(enrol({ course: "crs_base" }, shared("VELA-BASE-2026", 5000), courses).postings)).toEqual([
      ["1200", 22_000],
      ["4030", -17_000],
      ["2040", -5000],
    ]);
  });

  test("the parties of every tag it may draw from are loaded", () => {
    expect(new Set(priceTags(recipe.steps))).toEqual(new Set(["corso", "patente"]));
  });
});

test("uscita_vela v2: zero students allowed (team building) with instructor fee override", () => {
  const compiled = createLedger().post("uscita_vela", {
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

test("scrittura_manuale rejects unbalanced entries", () => {
  const ledger = createLedger();
  expect(() =>
    ledger.post("scrittura_manuale", {
      date,
      narration: "Sbilanciata",
      lines: [
        { accountCode: "5050", side: "debit", amountCents: 1000 },
        { accountCode: "1000", side: "credit", amountCents: 900 },
      ],
    }),
  ).toThrow(UnbalancedEntryError);
});

test("pagamento_istruttore v2: partial netting, and a pure netting that pays nothing out needs no method", () => {
  const ledger = createLedger();
  ledger.post("iscrizione_corso_patente", {
    member: "pty_ivo",
    course: "crs_entro",
    track: "entro_motore",
    price: "PAT-2026-ENTRO-M",
    date,
  });
  // The school boat out on a cruise: the rate follows the outing, not the boat.
  ledger.post("uscita_vela", {
    ...outing,
    reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
    participants: [{ party: "pty_anna", paidCash: true }],
  });
  const [course, lesson] = ledger.itemsOf("pty_ivo");

  const netted = ledger.post("pagamento_istruttore", {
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
  expect(course && course.originalAmountCents - course.allocatedCents).toBe(64_000);

  ledger.post("uscita_vela", {
    ...outing,
    reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
    participants: [{ party: "pty_bruno", paidCash: true }],
  });
  const second = ledger.itemsOf("pty_ivo").at(-1);
  expect(() =>
    ledger.post("pagamento_istruttore", {
      instructor: "pty_ivo",
      date,
      apAllocations: [{ openItemId: second?.id, amountCents: 6000 }],
    }),
  ).toThrow(PaymentMethodRequiredError);
});
