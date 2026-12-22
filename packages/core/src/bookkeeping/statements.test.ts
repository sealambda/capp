import { expect, test } from "vitest";
import { accounts, codeOf, createLedger } from "./fixtures.ts";
import {
  allocateProportional,
  computeAccrualRendiconto,
  computeActivityExtract,
  computeCashBasisRendiconto,
  computePartyStatement,
  computeRegistroIvaMinori,
  creditSources,
} from "./statements.ts";

type Ledger = ReturnType<typeof createLedger>;
const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);
const liquid = new Set(accounts.filter((account) => account.isLiquid).map((account) => account.id));
const between = <T>(rows: T[], date: (row: T) => string, from: string, to: string) =>
  rows.filter((row) => date(row) >= from && date(row) <= to);

function cashRendiconto(ledger: Ledger, from: string, to: string) {
  const liquidWhen = (dated: (date: string) => boolean) =>
    sum(
      ledger.postings.filter((row) => liquid.has(row.accountId) && dated(row.entryDate)).map((row) => row.amountCents),
    );
  return computeCashBasisRendiconto({
    accounts,
    postings: between(ledger.postings, (row) => row.entryDate, from, to),
    allocations: between(ledger.allocations, (row) => row.allocationDate, from, to),
    openingLiquidCents: liquidWhen((date) => date < from),
    closingLiquidCents: liquidWhen((date) => date <= to),
  });
}
const lines = (rows: { kind: string; accountCode: string; totalCents: number }[]) =>
  rows.map((row) => [row.kind, row.accountCode, row.totalCents]);

function partyStatement(ledger: Ledger, partyId: string, month = "2026-07") {
  return computePartyStatement({
    accounts,
    postings: ledger.postings.filter((row) => row.partyId === partyId),
    openItems: ledger.itemsOf(partyId),
    allocations: ledger.allocations.filter((row) => row.partyId === partyId),
    month,
    isInstructor: partyId === "pty_ivo",
    monthlyCapCents: 40_000,
  });
}
const memberStatement = (ledger: Ledger, partyId: string) => {
  const { summary, receivables } = partyStatement(ledger, partyId);
  return {
    openCharges: receivables.openItems,
    openTotalCents: sum(receivables.openItems.map((item) => item.openCents)),
    unallocatedCreditCents: receivables.unallocatedCreditCents,
    netBalanceDueCents: summary.receivableDueCents,
    depositsHeldCents: summary.depositsHeldCents,
  };
};
/** The party's ledger balance on one account. */
const balanceOn = (ledger: Ledger, partyId: string, code: string) =>
  sum(
    ledger.postings
      .filter((row) => row.partyId === partyId && codeOf(row.accountId) === code)
      .map((row) => row.amountCents),
  );
/** What the ledger itself says the party owes: the balance of its receivable accounts. */
const receivableBalance = (ledger: Ledger, partyId: string) =>
  sum(
    ledger.postings
      .filter((row) => row.partyId === partyId && ["1200", "1210"].includes(codeOf(row.accountId)))
      .map((row) => row.amountCents),
  );

const outing = {
  date: "2026-06-10",
  boat: "bot_1",
  instructor: "pty_ivo",
  reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
  participants: [
    { party: "pty_anna", paidCash: true },
    { party: "pty_bruno", paidCash: false },
    { party: "pty_carla", paidCash: false },
  ],
};

/** A season's worth of operations touching every way money moves. */
function season() {
  const ledger = createLedger();
  const post = ledger.post;
  post("tesseramento", {
    member: "pty_anna",
    date: "2026-01-15",
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: true,
    paymentMethod: "cash",
  });
  post("uscita_vela", outing);
  post("incasso_socio", { party: "pty_carla", date: "2026-06-12", amountCents: 5000, method: "bank_transfer" });
  // Bruno pays 80 for a 50 charge: 30 stay as an advance.
  post("incasso_socio", {
    party: "pty_bruno",
    date: "2026-06-15",
    amountCents: 8000,
    method: "pos_card",
    providerFeeCents: 100,
  });
  const expense = { expenseAccountCode: "5040", fiscalNature: "institutional", notes: "Cime" };
  post("spesa_generica", { ...expense, date: "2026-06-16", amountCents: 12_000, paidNow: true, paymentMethod: "cash" });
  post("spesa_generica", {
    ...expense,
    date: "2026-06-17",
    amountCents: 20_000,
    paidNow: false,
    supplier: "pty_cantiere",
    boat: "bot_1",
  });
  const [invoice] = ledger.itemsOf("pty_cantiere");
  post("pagamento_fornitore", {
    supplier: "pty_cantiere",
    date: "2026-07-01",
    apAllocations: [{ openItemId: invoice?.id, amountCents: 20_000 }],
    method: "bank_transfer",
  });
  post("noleggio_barca", {
    party: "pty_carla",
    boat: "bot_4",
    date: "2026-07-05",
    depositCents: 20_000,
    depositMethod: "cash",
  });
  post("gestione_cauzione", {
    party: "pty_carla",
    boat: "bot_4",
    date: "2026-07-06",
    returnCents: 15_000,
    forfeitCents: 5000,
    method: "cash",
  });
  post("versamento_cassa_banca", { date: "2026-07-07", amountCents: 3000 });
  post("regolamento_pos", { date: "2026-07-08", provider: "pos_card", grossCents: 7900, batchFeeCents: 50 });
  post("noleggio_barca", { party: "pty_ivo", boat: "bot_4", date: "2026-07-09" });
  const [refund, rental] = ledger.itemsOf("pty_ivo");
  post("pagamento_istruttore", {
    instructor: "pty_ivo",
    date: "2026-07-10",
    apAllocations: [{ openItemId: refund?.id, amountCents: 4000 }],
    arNettingAllocations: [{ openItemId: rental?.id, amountCents: 1000 }],
    method: "bank_transfer",
  });
  post("riversamento_tessere", { federation: "pty_uisp", date: "2026-07-11", amountCents: 1200, notes: "Tessere" });
  post("rimborso_socio", {
    party: "pty_anna",
    date: "2026-07-12",
    incomeAccountCode: "4030",
    amountCents: 5000,
    refundNow: true,
    method: "bank_transfer",
    reason: "Maltempo",
  });
  return ledger;
}

test("allocateProportional hands out every cent, the spare ones to the largest remainders", () => {
  expect(allocateProportional(100, [1, 1, 1])).toEqual([34, 33, 33]);
  expect(allocateProportional(5000, [4098, 902])).toEqual([4098, 902]);
  expect(allocateProportional(2500, [4098, 902])).toEqual([2049, 451]);
  expect(allocateProportional(1, [3800, 1200])).toEqual([1, 0]);
  expect(allocateProportional(700, [0, 0])).toEqual([0, 0]);
  for (const amount of [1, 7, 333, 9999]) expect(sum(allocateProportional(amount, [3800, 1200, 2300]))).toBe(amount);
});

test("cash-basis rendiconto: money is categorised where it moved, and ties out to the liquid accounts", () => {
  const report = cashRendiconto(season(), "2026-01-01", "2026-12-31");

  expect(lines(report.inflows)).toEqual([
    ["advances", "1200", 3000],
    ["account", "2030", 902],
    // The federation's share of Anna's card: collected on its behalf.
    ["account", "2040", 1200],
    ["account", "4010", 3800],
    ["account", "4030", 10_000],
    ["account", "4110", 4098],
    // The part of the deposit that was kept; the deposit itself came and went.
    ["account", "4220", 5000],
  ]);
  expect(lines(report.outflows)).toEqual([
    ["refunds", "1200", 5000],
    ["payables", "2040", 1200],
    ["account", "5010", 3000],
    ["account", "5040", 32_000],
    ["account", "5060", 150],
  ]);
  expect(report.totalInflowsCents - report.totalOutflowsCents).toBe(report.netCents);
  expect(report.tieOut).toEqual({ openingLiquidCents: 0, closingLiquidCents: report.netCents, ok: true });
  const commercial = report.inflows.find((row) => row.accountCode === "4110");
  expect(commercial).toMatchObject({ commercialCents: 4098, institutionalCents: 0 });
});

test("cash-basis rendiconto ties out in every sub-period, across year ends too", () => {
  const ledger = season();
  // 2026 charge and 2026 advance, both turned into income by 2027 payments.
  ledger.post("uscita_vela", { ...outing, date: "2026-12-20", participants: [{ party: "pty_anna", paidCash: false }] });
  ledger.post("incasso_socio", { party: "pty_anna", date: "2027-01-10", amountCents: 15_000, method: "bank_transfer" });

  for (const [from, to] of [
    ["2026-01-01", "2026-06-30"],
    ["2026-07-01", "2026-12-31"],
    ["2026-01-01", "2026-12-31"],
    ["2027-01-01", "2027-12-31"],
  ] as const) {
    expect(cashRendiconto(ledger, from, to).tieOut.ok, `${from}..${to}`).toBe(true);
  }
  const accrual = (from: string, to: string) =>
    computeAccrualRendiconto({ accounts, postings: between(ledger.postings, (row) => row.entryDate, from, to) });
  // The December outing is 2026 income by accrual…
  expect(accrual("2026-12-01", "2026-12-31").inflows).toMatchObject([
    { accountCode: "4030", institutionalCents: 15_000 },
  ]);
  expect(accrual("2027-01-01", "2027-12-31").inflows).toEqual([]);
  // …and 2027 income by cash.
  expect(lines(cashRendiconto(ledger, "2026-12-01", "2026-12-31").inflows)).toEqual([]);
  expect(lines(cashRendiconto(ledger, "2027-01-01", "2027-12-31").inflows)).toEqual([["account", "4030", 15_000]]);
});

test("accrual rendiconto: income earned and expenses incurred, institutional and commercial apart", () => {
  const ledger = season();
  const report = computeAccrualRendiconto({ accounts, postings: ledger.postings });

  expect(report.inflows.map((row) => [row.accountCode, row.institutionalCents, row.commercialCents])).toEqual([
    ["4010", 3800, 0],
    // Three outing shares, less the one refunded for bad weather.
    ["4030", 5000, 0],
    ["4040", 7500, 0],
    ["4110", 0, 19_098],
    ["4220", 5000, 0],
  ]);
  expect(report.outflows.map((row) => [row.accountCode, row.totalCents])).toEqual([
    ["5010", 4000],
    ["5040", 32_000],
    ["5060", 150],
  ]);
  expect(report.netCents).toBe(40_398 - 36_150);
});

test("member statement: what is open, what is credit, and it always equals the ledger", () => {
  const ledger = season();

  expect(memberStatement(ledger, "pty_bruno")).toMatchObject({
    openCharges: [],
    openTotalCents: 0,
    unallocatedCreditCents: 3000,
    netBalanceDueCents: -3000,
  });
  expect(memberStatement(ledger, "pty_carla")).toMatchObject({
    openCharges: [
      { description: "Noleggio barca Barca 4 del 2026-07-05", originalAmountCents: 18_300, openCents: 18_300 },
    ],
    netBalanceDueCents: 18_300,
    depositsHeldCents: 0,
  });
  // Ivo's rental was netted in part against what the school owes him.
  expect(memberStatement(ledger, "pty_ivo")).toMatchObject({ openTotalCents: 6500, unallocatedCreditCents: 0 });
  for (const partyId of ["pty_anna", "pty_bruno", "pty_carla", "pty_ivo"]) {
    expect(memberStatement(ledger, partyId).netBalanceDueCents, partyId).toBe(receivableBalance(ledger, partyId));
  }
});

test("a deposit is shown beside the balance while it is held", () => {
  const ledger = createLedger();
  ledger.post("noleggio_barca", {
    party: "pty_anna",
    boat: "bot_4",
    date: "2026-07-05",
    depositCents: 20_000,
    depositMethod: "bank_transfer",
  });
  expect(memberStatement(ledger, "pty_anna")).toMatchObject({ netBalanceDueCents: 15_000, depositsHeldCents: 20_000 });
});

test("credit sources: advances oldest first, each remembering how it was paid", () => {
  const ledger = createLedger();
  const pay = (date: string, amountCents: number, method: string) =>
    ledger.post("incasso_socio", { party: "pty_anna", date, amountCents, method });
  pay("2026-03-01", 3000, "cash");
  pay("2026-02-01", 2000, "bank_transfer");
  const sources = () =>
    creditSources({
      accounts,
      postings: ledger.postings.filter((row) => row.partyId === "pty_anna"),
      openItems: ledger.itemsOf("pty_anna"),
      allocations: ledger.allocations,
    }).map((source) => [source.entryDate, source.kind, source.remainingCents]);

  expect(sources()).toEqual([
    ["2026-02-01", "bank_payment", 2000],
    ["2026-03-01", "cash_payment", 3000],
  ]);
  // A refund of 2500 uses up the oldest credit first; a credit note adds one that no money backs.
  ledger.post("rimborso_socio", {
    party: "pty_anna",
    date: "2026-04-01",
    incomeAccountCode: "4030",
    amountCents: 2500,
    refundNow: true,
    method: "cash",
    reason: "Storno",
  });
  expect(sources()).toEqual([
    ["2026-03-01", "cash_payment", 2500],
    ["2026-04-01", "credit_note", 2500],
  ]);
  expect(memberStatement(ledger, "pty_anna").netBalanceDueCents).toBe(receivableBalance(ledger, "pty_anna"));
});

test("party statement: one party, many roles; every balance equals the ledger", () => {
  const ledger = season();
  ledger.post("vendita_commerciale", {
    customer: "pty_ivo",
    date: "2026-08-01",
    description: "Sponsorizzazione",
    totalCents: 12_200,
    incomeAccountCode: "4120",
    paidNow: false,
    dueDate: "2026-09-01",
  });
  ledger.post("noleggio_barca", {
    party: "pty_anna",
    boat: "bot_4",
    date: "2026-08-02",
    depositCents: 20_000,
    depositMethod: "cash",
  });
  ledger.post("tesseramento", {
    member: "pty_bruno",
    date: "2026-08-03",
    seasonYear: 2027,
    cards: ["CLUB", "UISP"],
    paidNow: false,
  });

  const ivo = partyStatement(ledger, "pty_ivo");
  expect(ivo.summary).toMatchObject({
    receivableInstitutionalCents: 6500,
    receivableCommercialCents: 12_200,
    receivableDueCents: 18_700,
  });
  expect(ivo.receivables.openItems.map((item) => [item.controlAccountCode, item.openCents, item.dueDate])).toEqual([
    ["1200", 6500, null],
    ["1210", 12_200, "2026-09-01"],
  ]);
  expect(partyStatement(ledger, "pty_anna").deposits).toEqual([{ boatId: "bot_4", heldCents: 20_000 }]);
  // A federation is owed its share of every card, without an open item per card.
  const uisp = partyStatement(ledger, "pty_uisp");
  expect(uisp.summary.payableByAccount["2040"]).toBeGreaterThan(0);
  expect(uisp.payables.openItems).toEqual([]);
  expect(partyStatement(ledger, "pty_anna").instructor).toBeNull();

  for (const partyId of ["pty_anna", "pty_bruno", "pty_carla", "pty_ivo", "pty_uisp", "pty_cantiere"]) {
    const { summary, receivables } = partyStatement(ledger, partyId);
    expect(summary.receivableInstitutionalCents, partyId).toBe(balanceOn(ledger, partyId, "1200"));
    expect(summary.receivableCommercialCents, partyId).toBe(balanceOn(ledger, partyId, "1210"));
    expect(summary.receivableDueCents, partyId).toBe(
      sum(receivables.openItems.map((item) => item.openCents)) - receivables.unallocatedCreditCents,
    );
    for (const code of ["2010", "2020", "2040"]) {
      expect(summary.payableByAccount[code], `${partyId} ${code}`).toBe(0 - balanceOn(ledger, partyId, code));
    }
    expect(summary.depositsHeldCents, partyId).toBe(0 - balanceOn(ledger, partyId, "2050"));
    expect(summary.netPositionCents, partyId).toBe(summary.receivableDueCents - summary.payableDueCents);
  }
});

test("party statement: what an instructor owes and is owed, and how much of it can be netted", () => {
  const ledger = createLedger();
  ledger.post("noleggio_barca", { party: "pty_ivo", boat: "bot_4", date: "2026-06-01" });
  for (const date of ["2026-06-10", "2026-06-11"]) {
    ledger.post("uscita_vela", {
      ...outing,
      boat: "bot_4",
      reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
      date,
      participants: [{ party: "pty_anna", paidCash: true }],
    });
  }
  expect(partyStatement(ledger, "pty_ivo", "2026-06").summary).toMatchObject({
    receivableDueCents: 7500,
    payableDueCents: 12_000,
    netPositionCents: -4500,
    nettableInstructorCents: 7500,
  });
});

test("instructor statement: open reimbursements by month and boat, and the monthly cap meter", () => {
  const ledger = createLedger();
  for (const date of ["2026-06-10", "2026-06-11", "2026-07-02"]) ledger.post("uscita_vela", { ...outing, date });
  ledger.post("noleggio_barca", { party: "pty_ivo", boat: "bot_4", date: "2026-06-12" });
  const [june1, june2, , rental] = ledger.itemsOf("pty_ivo");
  ledger.post("pagamento_istruttore", {
    instructor: "pty_ivo",
    date: "2026-07-03",
    apAllocations: [
      { openItemId: june1?.id, amountCents: 4000 },
      { openItemId: june2?.id, amountCents: 2000 },
    ],
    arNettingAllocations: [{ openItemId: rental?.id, amountCents: 1500 }],
    method: "bank_transfer",
  });
  const statement = (month: string) => partyStatement(ledger, "pty_ivo", month).instructor;
  expect(statement("2026-07")).toMatchObject({
    groups: [
      { month: "2026-06", boatId: "bot_1", openCents: 2000, count: 1 },
      { month: "2026-07", boatId: "bot_1", openCents: 4000, count: 1 },
    ],
    openTotalCents: 6000,
    // Netted or paid out, it counts: 1500 + 4500.
    monthSettledGrossCents: 6000,
    ytdSettledGrossCents: 6000,
    monthlyCapCents: 40_000,
    capExceeded: false,
  });
  expect(statement("2026-06")).toMatchObject({ monthSettledGrossCents: 0, ytdSettledGrossCents: 6000 });
});

test("registro IVA minori: commercial takings by month and quarter, half the VAT, 3% for IRES", () => {
  const ledger = season();
  const report = computeRegistroIvaMinori({
    accounts,
    postings: ledger.postings,
    year: 2026,
    ceilingCents: 40_000_000,
  });

  expect(report.months[5]).toEqual({
    label: "2026-06",
    imponibileCents: 4098,
    ivaIncassataCents: 902,
    ivaDovutaForfaitCents: 451,
  });
  expect(report.months[6]).toEqual({
    label: "2026-07",
    imponibileCents: 15_000,
    ivaIncassataCents: 3300,
    ivaDovutaForfaitCents: 1650,
  });
  expect(report.quarters.map((quarter) => quarter.ivaIncassataCents)).toEqual([0, 902, 3300, 0]);
  expect(report).toMatchObject({
    ytdCommercialTotalCents: 19_098,
    ceilingCents: 40_000_000,
    ceilingExceeded: false,
    // 19 098 × 3% = 572.94
    iresForfaitBaseCents: 573,
  });
});

test("activity extract: result per boat and per course", () => {
  const ledger = season();
  ledger.post("iscrizione_corso_patente", {
    member: "pty_anna",
    course: "crs_entro",
    track: "entro_motore",
    price: "PAT-2026-ENTRO-M",
    date: "2026-03-01",
  });
  const extract = computeActivityExtract({ accounts, postings: ledger.postings });

  expect(extract.boats).toEqual([
    // Outing shares 5000 + 5000 + 4098 net; instructor 4000 and the unpaid invoice 20 000.
    { id: "bot_1", incomeCents: 14_098, expenseCents: 24_000, netCents: -9902 },
    // Two rentals (15 000 net + 7500) and the deposit kept.
    { id: "bot_4", incomeCents: 27_500, expenseCents: 0, netCents: 27_500 },
  ]);
  expect(extract.courses).toEqual([{ id: "crs_entro", incomeCents: 70_000, expenseCents: 0, netCents: 70_000 }]);
});
