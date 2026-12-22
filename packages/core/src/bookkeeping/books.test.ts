import { expect, test } from "vitest";
import {
  computeAccountRegister,
  computeAging,
  computeBalanceSheet,
  computeIncomeStatement,
  computeTrialBalance,
  monthsBetween,
} from "./books.ts";
import { accounts, codeOf, createLedger } from "./fixtures.ts";
import { computeAccrualRendiconto } from "./statements.ts";
import type { PostingView } from "./types.ts";

type Ledger = ReturnType<typeof createLedger>;
const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);

/** Two seasons touching cash, bank, receivables, payables, VAT and deposits. */
function books() {
  const ledger = createLedger();
  const outing = { boat: "bot_1", instructor: "pty_ivo", reimbursement: "RIMBORSO-USCITA-2026-SCUOLA" };
  ledger.post("tesseramento", {
    member: "pty_anna",
    date: "2026-01-15",
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: true,
    paymentMethod: "cash",
  });
  ledger.post("uscita_vela", {
    ...outing,
    date: "2026-06-10",
    participants: [
      { party: "pty_anna", paidCash: true },
      { party: "pty_carla", paidCash: false },
    ],
  });
  ledger.post("noleggio_barca", {
    party: "pty_bruno",
    boat: "bot_4",
    date: "2026-07-05",
    depositCents: 20_000,
    depositMethod: "bank_transfer",
  });
  ledger.post("spesa_generica", {
    date: "2026-08-01",
    expenseAccountCode: "5040",
    amountCents: 12_000,
    fiscalNature: "institutional",
    paidNow: false,
    supplier: "pty_cantiere",
    invoiceRef: "FT 9",
    notes: "Vernice",
  });
  ledger.post("vendita_commerciale", {
    customer: "pty_carla",
    date: "2027-02-01",
    description: "Sponsor",
    totalCents: 12_200,
    incomeAccountCode: "4120",
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  return ledger;
}

/** What the repository's grouped queries return, computed over the in-memory ledger. */
const trialRows = (postings: PostingView[], from: string, to: string) =>
  accounts.map((account) => {
    const mine = postings.filter((row) => row.accountId === account.id && row.entryDate <= to);
    const inPeriod = mine.filter((row) => row.entryDate >= from);
    return {
      accountId: account.id,
      priorCents: sum(mine.filter((row) => row.entryDate < `${from.slice(0, 4)}-01-01`).map((row) => row.amountCents)),
      openingCents: sum(mine.filter((row) => row.entryDate < from).map((row) => row.amountCents)),
      debitCents: sum(inPeriod.filter((row) => row.amountCents > 0).map((row) => row.amountCents)),
      creditCents: sum(inPeriod.filter((row) => row.amountCents < 0).map((row) => -row.amountCents)),
    };
  });
const movements = (postings: PostingView[], from: string, to: string) =>
  postings
    .filter((row) => row.entryDate >= from && row.entryDate <= to)
    .map((row) => ({
      accountId: row.accountId,
      fiscalNature: row.fiscalNature,
      month: row.entryDate.slice(0, 7),
      amountCents: row.amountCents,
    }));
const balances = (ledger: Ledger, keep: (date: string) => boolean) =>
  accounts.map((account) => ({
    accountId: account.id,
    sumCents: sum(
      ledger.postings
        .filter((row) => row.accountId === account.id && keep(row.entryDate))
        .map((row) => row.amountCents),
    ),
  }));

test("months between two dates, across a year end", () => {
  expect(monthsBetween("2026-11-15", "2027-02-01")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  expect(monthsBetween("2026-01-01", "2026-01-31")).toEqual(["2026-01"]);
});

test("trial balance: debits equal credits and closing balances net to zero, period after period", () => {
  const ledger = books();
  for (const [from, to] of [
    ["2026-01-01", "2026-12-31"],
    ["2027-01-01", "2027-12-31"],
    ["2026-06-01", "2026-06-30"],
  ] as const) {
    const report = computeTrialBalance(accounts, trialRows(ledger.postings, from, to));
    expect(report.balanced, from).toBe(true);
    expect(report.totals.debitCents, from).toBe(report.totals.creditCents);
    expect(report.totals.closingCents, from).toBe(0);
  }
  const y2027 = computeTrialBalance(accounts, trialRows(ledger.postings, "2027-01-01", "2027-12-31"));
  // 2026 carries into 2027 as opening balances: cash from the card and the outing.
  expect(y2027.lines.find((line) => line.code === "1000")).toMatchObject({
    openingCents: 5000 + 7500,
    debitCents: 0,
    creditCents: 0,
    closingCents: 12_500,
  });
  // Income and expenses do not: 2026's are the result of earlier years, as in the balance sheet.
  expect(y2027.lines.filter((line) => line.type === "income" || line.type === "expense")).toMatchObject([
    { code: "4120", openingCents: 0, closingCents: -10_000 },
  ]);
  const sheet2027 = computeBalanceSheet(
    accounts,
    balances(ledger, (date) => date <= "2027-12-31"),
    balances(ledger, (date) => date < "2027-01-01"),
  );
  expect(y2027.priorYearsCents).toBe(0 - sheet2027.priorYearsResultCents);
  expect(y2027.priorYearsCents).not.toBe(0);
  // Mid-year, they open with the year so far.
  const june = computeTrialBalance(accounts, trialRows(ledger.postings, "2026-06-01", "2026-06-30"));
  expect(june.lines.find((line) => line.code === "4010")).toMatchObject({ openingCents: -3800 });
  expect(june.priorYearsCents).toBe(0);
  // One party's postings only: legitimately not balanced on their own.
  const anna = ledger.postings.filter((row) => row.partyId === "pty_anna");
  expect(computeTrialBalance(accounts, trialRows(anna, "2026-01-01", "2026-12-31")).balanced).toBe(false);
});

test("income statement: totals by nature and month agree with the accrual rendiconto", () => {
  const ledger = books();
  const months = monthsBetween("2026-01-01", "2026-12-31");
  const report = computeIncomeStatement(accounts, movements(ledger.postings, "2026-01-01", "2026-12-31"), months);
  const accrual = computeAccrualRendiconto({
    accounts,
    postings: ledger.postings.filter((row) => row.entryDate <= "2026-12-31"),
  });
  expect(report.result.totalCents).toBe(accrual.netCents);
  expect(sum(report.result.monthly)).toBe(report.result.totalCents);
  expect(report.income.lines.map((line) => [line.code, line.institutionalCents, line.commercialCents])).toEqual([
    ["4010", 3800, 0],
    ["4030", 7500, 0],
    ["4040", 15_000, 0],
    ["4110", 0, 6148],
  ]);
  expect(report.expense.lines.map((line) => [line.code, line.totalCents])).toEqual([
    ["5010", 4000],
    ["5040", 12_000],
  ]);
  expect(report.income.total.monthly[5]).toBe(7500 + 6148);
});

test("balance sheet: balanced at every date, earlier years' result kept in equity", () => {
  const ledger = books();
  for (const [asOf, yearStart] of [
    ["2026-06-30", "2026-01-01"],
    ["2026-12-31", "2026-01-01"],
    ["2027-03-31", "2027-01-01"],
  ] as const) {
    const sheet = computeBalanceSheet(
      accounts,
      balances(ledger, (date) => date <= asOf),
      balances(ledger, (date) => date < yearStart),
    );
    expect(sheet.isBalanced, asOf).toBe(true);
  }
  const sheet = computeBalanceSheet(
    accounts,
    balances(ledger, (date) => date <= "2027-03-31"),
    balances(ledger, (date) => date < "2027-01-01"),
  );
  const result2026 = computeAccrualRendiconto({
    accounts,
    postings: ledger.postings.filter((row) => row.entryDate <= "2026-12-31"),
  }).netCents;
  expect(sheet.priorYearsResultCents).toBe(result2026);
  expect(sheet.currentResultCents).toBe(10_000);
  expect(sheet.liabilities.lines.map((line) => [line.code, line.balanceCents])).toEqual([
    ["2010", 4000],
    ["2020", 12_000],
    ["2030", 3552],
    ["2040", 1200],
    ["2050", 20_000],
  ]);
});

test("account register: running balance from the opening, debits and credits apart, a point per day", () => {
  const ledger = books();
  const bank = accounts.find((account) => account.code === "1010")?.id;
  const rows = ledger.postings.filter((row) => row.accountId === bank);
  const register = computeAccountRegister(1000, rows);
  expect(register.lines.map((line) => [line.entryDate, line.debitCents, line.creditCents, line.balanceCents])).toEqual([
    ["2026-07-05", 20_000, 0, 21_000],
    ["2027-02-01", 12_200, 0, 33_200],
  ]);
  expect(register.closingCents).toBe(33_200);
  expect(register.sparkline).toEqual([
    { date: "2026-07-05", balanceCents: 21_000 },
    { date: "2027-02-01", balanceCents: 33_200 },
  ]);
});

test("aging: open items by days past their due date (or their date), receivables and payables apart", () => {
  const ledger = books();
  const items = [...ledger.itemsOf("pty_carla"), ...ledger.itemsOf("pty_cantiere"), ...ledger.itemsOf("pty_bruno")];
  const report = computeAging(
    items.map((item) => (item.partyId === "pty_cantiere" ? { ...item, dueDate: "2026-09-30" } : item)),
    "2026-10-15",
  );
  expect(
    report.items.map((line) => [line.partyId, codeOf(line.controlAccountId), line.bucket, line.daysPastDue]),
  ).toEqual([
    ["pty_carla", "1210", "days_over_90", 127],
    ["pty_cantiere", "2020", "days_0_30", 15],
    ["pty_bruno", "1200", "days_over_90", 102],
  ]);
  expect(report.payable).toMatchObject({ days_0_30: 12_000, not_due: 0 });
  // The year's last day, asked for in September: the supplier's invoice is not late yet.
  const early = computeAging(
    items.map((item) => (item.partyId === "pty_cantiere" ? { ...item, dueDate: "2026-09-30" } : item)),
    "2026-12-31",
    "2026-09-15",
  );
  expect(early.payable).toMatchObject({ not_due: 12_000, days_61_90: 0 });
  expect(early.asOf).toBe("2026-12-31");
  // Settled items are not open: Carla's commercial sale of 2027 was paid at once.
  expect(report.items.some((line) => line.description === "Sponsor")).toBe(false);
});
