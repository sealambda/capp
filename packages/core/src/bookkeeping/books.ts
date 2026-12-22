import type { Account, MoneyCents, OpenItemView } from "./types.ts";

// The accountant's views of the ledger (trial balance, income statement, balance sheet, account
// register, aging), derived from rows the repository aggregates. Pure, like `statements.ts`.

const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);
const accountLine = ({ code, name, type, parentCode }: Account) => ({ code, name, type, parentCode });

/** Every month `YYYY-MM` from the one `from` falls in to the one `to` falls in. */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  let [year, month] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key > last) return months;
    months.push(key);
    [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1];
  }
}

/**
 * Bilancio di verifica: per account, the balance before the period, its debits and credits, the
 * balance after. Income and expenses start every fiscal year at zero, as in the other reports:
 * what they held before it (`priorCents`) is `priorYearsCents`, the result of earlier years.
 * Unfiltered, debits equal credits and the closing balances add up to zero.
 */
export function computeTrialBalance(
  accounts: Account[],
  rows: {
    accountId: string;
    priorCents: MoneyCents;
    openingCents: MoneyCents;
    debitCents: MoneyCents;
    creditCents: MoneyCents;
  }[],
) {
  const byAccount = new Map(rows.map((row) => [row.accountId, row]));
  let priorYearsCents = 0;
  const lines = accounts
    .map((account) => {
      const row = byAccount.get(account.id);
      const priorCents = account.type === "income" || account.type === "expense" ? (row?.priorCents ?? 0) : 0;
      priorYearsCents += priorCents;
      const openingCents = (row?.openingCents ?? 0) - priorCents;
      const debitCents = row?.debitCents ?? 0;
      const creditCents = row?.creditCents ?? 0;
      return {
        ...accountLine(account),
        openingCents,
        debitCents,
        creditCents,
        closingCents: openingCents + debitCents - creditCents,
      };
    })
    .filter((line) => line.openingCents !== 0 || line.debitCents !== 0 || line.creditCents !== 0);
  const totals = {
    openingCents: sum(lines.map((line) => line.openingCents)) + priorYearsCents,
    debitCents: sum(lines.map((line) => line.debitCents)),
    creditCents: sum(lines.map((line) => line.creditCents)),
    closingCents: sum(lines.map((line) => line.closingCents)) + priorYearsCents,
  };
  return {
    lines,
    priorYearsCents,
    totals,
    balanced: totals.debitCents === totals.creditCents && totals.closingCents === 0 && totals.openingCents === 0,
  };
}

type Amounts = {
  institutionalCents: MoneyCents;
  commercialCents: MoneyCents;
  totalCents: MoneyCents;
  monthly: MoneyCents[];
};
const zero = (months: number): Amounts => ({
  institutionalCents: 0,
  commercialCents: 0,
  totalCents: 0,
  monthly: Array.from({ length: months }, () => 0),
});
const add = (into: Amounts, from: Amounts) => {
  into.institutionalCents += from.institutionalCents;
  into.commercialCents += from.commercialCents;
  into.totalCents += from.totalCents;
  from.monthly.forEach((cents, index) => {
    into.monthly[index] = (into.monthly[index] ?? 0) + cents;
  });
};

/**
 * Conto economico: income and expenses per account, institutional and commercial apart, month by
 * month. Amounts read positive on each account's own side.
 */
export function computeIncomeStatement(
  accounts: Account[],
  movements: { accountId: string; fiscalNature: string; month: string; amountCents: MoneyCents }[],
  months: string[],
) {
  const own = new Map<string, Amounts>();
  const byId = new Map(accounts.map((account) => [account.id, account]));
  for (const movement of movements) {
    const account = byId.get(movement.accountId);
    if (!account || (account.type !== "income" && account.type !== "expense")) continue;
    const cents = account.type === "income" ? 0 - movement.amountCents : movement.amountCents;
    const amounts = own.get(account.code) ?? zero(months.length);
    if (movement.fiscalNature === "institutional") amounts.institutionalCents += cents;
    if (movement.fiscalNature === "commercial") amounts.commercialCents += cents;
    amounts.totalCents += cents;
    const index = months.indexOf(movement.month);
    if (index >= 0) amounts.monthly[index] = (amounts.monthly[index] ?? 0) + cents;
    own.set(account.code, amounts);
  }
  const section = (type: "income" | "expense") => {
    const lines = accounts.flatMap((account) => {
      const amounts = account.type === type ? own.get(account.code) : undefined;
      return amounts ? [{ ...accountLine(account), ...amounts }] : [];
    });
    const total = zero(months.length);
    for (const line of lines) add(total, line);
    return { lines, total };
  };
  const income = section("income");
  const expense = section("expense");
  const result = zero(months.length);
  add(result, income.total);
  result.institutionalCents -= expense.total.institutionalCents;
  result.commercialCents -= expense.total.commercialCents;
  result.totalCents -= expense.total.totalCents;
  result.monthly = result.monthly.map((cents, index) => cents - (expense.total.monthly[index] ?? 0));
  return { months, income, expense, result };
}

/**
 * Stato patrimoniale as of a date. Periods are locked, never closed into equity, so equity also
 * shows the result of earlier years (`priorYears`: balances before the fiscal year starts) and of
 * the year so far. Assets always equal liabilities plus equity plus both results.
 */
export function computeBalanceSheet(
  accounts: Account[],
  closing: { accountId: string; sumCents: MoneyCents }[],
  priorYears: { accountId: string; sumCents: MoneyCents }[],
) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const resultOf = (rows: typeof closing) =>
    0 -
    sum(
      rows
        .filter((row) => {
          const type = byId.get(row.accountId)?.type;
          return type === "income" || type === "expense";
        })
        .map((row) => row.sumCents),
    );
  const balances = new Map(closing.map((row) => [row.accountId, row.sumCents]));
  const side = (type: Account["type"], sign: 1 | -1) => {
    const lines = accounts
      .filter((account) => account.type === type)
      .map((account) => ({ ...accountLine(account), balanceCents: sign * (balances.get(account.id) ?? 0) || 0 }))
      .filter((line) => line.balanceCents !== 0);
    return { lines, totalCents: sum(lines.map((line) => line.balanceCents)) };
  };
  const assets = side("asset", 1);
  const liabilities = side("liability", -1);
  const equity = side("equity", -1);
  const priorYearsResultCents = resultOf(priorYears);
  const currentResultCents = resultOf(closing) - priorYearsResultCents;
  const totalLiabilitiesAndEquityCents =
    liabilities.totalCents + equity.totalCents + priorYearsResultCents + currentResultCents;
  return {
    assets,
    liabilities,
    equity,
    priorYearsResultCents,
    currentResultCents,
    totalLiabilitiesAndEquityCents,
    isBalanced: assets.totalCents === totalLiabilitiesAndEquityCents,
  };
}

/** Scheda conto: one account's postings with the running balance, and its balance day by day. */
export function computeAccountRegister<T extends { entryDate: string; amountCents: MoneyCents }>(
  openingCents: MoneyCents,
  postings: T[],
) {
  let balanceCents = openingCents;
  const lines = postings.map((posting) => {
    balanceCents += posting.amountCents;
    return {
      ...posting,
      debitCents: Math.max(posting.amountCents, 0),
      creditCents: Math.max(-posting.amountCents, 0),
      balanceCents,
    };
  });
  const daily = new Map<string, MoneyCents>();
  for (const line of lines) daily.set(line.entryDate, line.balanceCents);
  return {
    openingCents,
    lines,
    closingCents: balanceCents,
    sparkline: [...daily].map(([date, cents]) => ({ date, balanceCents: cents })),
  };
}

export const AGING_BUCKETS = ["not_due", "days_0_30", "days_31_60", "days_61_90", "days_over_90"] as const;

/**
 * Partite aperte: what is still open, by how long past due (its due date, or its date without
 * one). Lateness is counted up to `today` at most: nothing is late as of a day yet to come.
 */
export function computeAging(items: OpenItemView[], asOf: string, today: string = asOf) {
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  const until = day(asOf < today ? asOf : today);
  const bucketOf = (due: string): (typeof AGING_BUCKETS)[number] => {
    const late = until - day(due);
    if (late <= 0) return "not_due";
    if (late <= 30) return "days_0_30";
    if (late <= 60) return "days_31_60";
    if (late <= 90) return "days_61_90";
    return "days_over_90";
  };
  const open = items
    .map((item) => ({ item, openCents: item.originalAmountCents - item.allocatedCents }))
    .filter(({ openCents }) => openCents > 0)
    .map(({ item, openCents }) => {
      const due = item.dueDate ?? item.itemDate;
      return {
        id: item.id,
        direction: item.direction,
        partyId: item.partyId,
        controlAccountId: item.controlAccountId,
        itemDate: item.itemDate,
        dueDate: item.dueDate,
        description: item.description,
        originalAmountCents: item.originalAmountCents,
        openCents,
        daysPastDue: Math.max(0, until - day(due)),
        bucket: bucketOf(due),
      };
    });
  const totals = (direction: OpenItemView["direction"]) =>
    Object.fromEntries(
      AGING_BUCKETS.map((bucket) => [
        bucket,
        sum(
          open.filter((line) => line.direction === direction && line.bucket === bucket).map((line) => line.openCents),
        ),
      ]),
    ) as Record<(typeof AGING_BUCKETS)[number], MoneyCents>;
  return { asOf, items: open, receivable: totals("receivable"), payable: totals("payable") };
}
