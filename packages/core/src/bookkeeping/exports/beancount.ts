import type { Account, MoneyCents } from "../types.ts";

// The ledger as a plain-text Beancount file: every account opened, the period's opening balances,
// each journal entry as a transaction, and balance assertions at the end. Same books, same bytes.

const ROOT: Record<Account["type"], string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  expense: "Expenses",
};
const VALID_NAME = /^(Assets|Liabilities|Equity|Income|Expenses)(:[A-Z0-9][A-Za-z0-9-]*)+$/;
const OPENING = "Equity:Saldi-Apertura";

/** The account's Beancount name: its own if it has a valid one, else one made from its code. */
export const beancountName = (account: Pick<Account, "type" | "code" | "beancountName">) =>
  account.beancountName && VALID_NAME.test(account.beancountName)
    ? account.beancountName
    : `${ROOT[account.type]}:Conto-${account.code.replace(/[^A-Za-z0-9-]/g, "-")}`;

const amount = (cents: MoneyCents, currency: string) => {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")} ${currency}`;
};
const quoted = (text: string) => `"${text.replace(/[\\"]/g, "'").replace(/\s+/g, " ").trim()}"`;
const nextDay = (date: string) => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
};

export interface BeancountEntry {
  fiscalYear: number;
  entryNumber: number;
  entryDate: string;
  operationId: string;
  narration: string;
  postings: { accountId: string; amountCents: MoneyCents; party: string | null; externalRef: string | null }[];
}

export function toBeancount(input: {
  title: string;
  currency: string;
  from: string;
  to: string;
  accounts: Account[];
  /** Balances before `from`. */
  opening: { accountId: string; sumCents: MoneyCents }[];
  entries: BeancountEntry[];
}): string {
  const { currency } = input;
  const byId = new Map(input.accounts.map((account) => [account.id, account]));
  const name = (accountId: string) => {
    const account = byId.get(accountId);
    if (!account) throw new Error(`Unknown account ${accountId}`);
    return beancountName(account);
  };
  const isBalanceSheet = (accountId: string) => {
    const type = byId.get(accountId)?.type;
    return type === "asset" || type === "liability" || type === "equity";
  };
  const entries = [...input.entries].sort(
    (a, b) => a.entryDate.localeCompare(b.entryDate) || a.fiscalYear - b.fiscalYear || a.entryNumber - b.entryNumber,
  );
  // Earlier years' income and expenses are already in the result: only balance-sheet accounts open.
  const opening = input.opening
    .filter((row) => row.sumCents !== 0 && isBalanceSheet(row.accountId))
    .sort((a, b) => name(a.accountId).localeCompare(name(b.accountId)));

  const used = new Set<string>();
  for (const row of opening) used.add(name(row.accountId));
  if (opening.length > 0) used.add(OPENING);
  for (const entry of entries) for (const posting of entry.postings) used.add(name(posting.accountId));

  const closing = new Map<string, MoneyCents>();
  const book = (accountId: string, cents: MoneyCents) => {
    if (!isBalanceSheet(accountId) || byId.get(accountId)?.type === "equity") return;
    closing.set(name(accountId), (closing.get(name(accountId)) ?? 0) + cents);
  };

  const lines = [
    `option "title" ${quoted(input.title)}`,
    `option "operating_currency" ${quoted(currency)}`,
    "",
    ...[...used].sort().map((account) => `${input.from} open ${account} ${currency}`),
    "",
  ];
  if (opening.length > 0) {
    lines.push(`${input.from} * "Saldi di apertura"`);
    for (const row of opening) {
      lines.push(`  ${name(row.accountId)}  ${amount(row.sumCents, currency)}`);
      book(row.accountId, row.sumCents);
    }
    lines.push(`  ${OPENING}  ${amount(0 - opening.reduce((total, row) => total + row.sumCents, 0), currency)}`, "");
  }
  for (const entry of entries) {
    lines.push(
      `${entry.entryDate} * ${quoted(entry.narration)}`,
      `  entry: "${entry.fiscalYear}/${entry.entryNumber}"`,
      `  operation: "${entry.operationId}"`,
    );
    for (const posting of entry.postings) {
      lines.push(`  ${name(posting.accountId)}  ${amount(posting.amountCents, currency)}`);
      if (posting.party) lines.push(`    party: ${quoted(posting.party)}`);
      if (posting.externalRef) lines.push(`    ref: ${quoted(posting.externalRef)}`);
      book(posting.accountId, posting.amountCents);
    }
    lines.push("");
  }
  // Assertions are checked at the start of their day: the day after the period ends.
  const assertOn = nextDay(input.to);
  for (const [account, cents] of [...closing].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`${assertOn} balance ${account}  ${amount(cents, currency)}`);
  }
  return `${lines.join("\n")}\n`;
}
