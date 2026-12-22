import { strFromU8, unzipSync } from "fflate";

// Readers for what the exports write, shared by the unit and the integration tests: they check
// the files the way an accountant's tools would read them.

/** The parts of an .xlsx a test cares about: sheet names, and each sheet's cells by reference. */
export function readXlsx(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const text = (path: string) => strFromU8(files[path] ?? new Uint8Array());
  const names = [...text("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((match) => match[1] ?? "");
  const sheets = names.map((name, index) => {
    const xml = text(`xl/worksheets/sheet${index + 1}.xml`);
    const cells = new Map<
      string,
      { type: string | null; style: string | null; value: string; formula: string | null }
    >();
    for (const match of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*)>(.*?)<\/c>/g)) {
      const [, ref = "", attributes = "", inner = ""] = match;
      cells.set(ref, {
        type: attributes.match(/t="(\w+)"/)?.[1] ?? null,
        style: attributes.match(/s="(\d+)"/)?.[1] ?? null,
        value: inner.match(/<v>([^<]*)<\/v>/)?.[1] ?? inner.match(/<t[^>]*>([^<]*)<\/t>/)?.[1] ?? "",
        formula: inner.match(/<f>([^<]*)<\/f>/)?.[1] ?? null,
      });
    }
    return { name, xml, cells };
  });
  return { files, names, sheets, text };
}

const NAME = /^(Assets|Liabilities|Equity|Income|Expenses)(:[A-Z0-9][A-Za-z0-9-]*)+$/;
/** `-12`, `50` → -1250 cents. */
const cents = (units: string, hundredths: string) =>
  (units.startsWith("-") ? -1 : 1) * (Math.abs(Number(units)) * 100 + Number(hundredths));

/**
 * A structural check of a Beancount file (no `bean-check` in CI): accounts opened before use,
 * valid names, every transaction balanced, and each balance assertion true.
 */
export function checkBeancount(text: string): string[] {
  const errors: string[] = [];
  const opened = new Set<string>();
  const balances = new Map<string, number>();
  let transaction: { line: number; total: number } | null = null;
  const close = () => {
    if (transaction && transaction.total !== 0)
      errors.push(`line ${transaction.line}: unbalanced by ${transaction.total}`);
    transaction = null;
  };
  text.split("\n").forEach((line, index) => {
    const open = line.match(/^\d{4}-\d{2}-\d{2} open (\S+) EUR$/);
    const header = line.match(/^\d{4}-\d{2}-\d{2} \* "[^"]*"$/);
    const posting = line.match(/^ {2}(\S+) {2}(-?\d+)\.(\d{2}) EUR$/);
    const meta = line.match(/^ {2,4}[a-z][a-z0-9_-]*: "[^"]*"$/);
    const balance = line.match(/^\d{4}-\d{2}-\d{2} balance (\S+) {2}(-?\d+)\.(\d{2}) EUR$/);
    if (open) {
      close();
      if (!NAME.test(open[1] ?? "")) errors.push(`line ${index + 1}: bad name ${open[1]}`);
      opened.add(open[1] ?? "");
    } else if (header) {
      close();
      transaction = { line: index + 1, total: 0 };
    } else if (posting && transaction) {
      const [, account = "", units = "0", hundredths = "0"] = posting;
      const signed = cents(units, hundredths);
      if (!opened.has(account)) errors.push(`line ${index + 1}: ${account} not opened`);
      (transaction as { total: number }).total += signed;
      balances.set(account, (balances.get(account) ?? 0) + signed);
    } else if (meta && transaction) {
      // Metadata of the transaction or of its last posting.
    } else if (balance) {
      close();
      const [, account = "", units = "0", hundredths = "0"] = balance;
      const expected = cents(units, hundredths);
      if ((balances.get(account) ?? 0) !== expected) {
        errors.push(`line ${index + 1}: ${account} is ${balances.get(account)} not ${expected}`);
      }
    } else if (line.trim() === "" || line.startsWith("option ")) {
      close();
    } else {
      errors.push(`line ${index + 1}: cannot read "${line}"`);
    }
  });
  close();
  return errors;
}
