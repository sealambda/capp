// Turns a club's list into the body of a trial import: docs/people.csv and docs/balances.csv are the
// formats, docs/import.md the steps.
import { readFileSync, writeFileSync } from "node:fs";
import { balancesFromCsv, peopleFromCsv } from "../packages/core/src/directory/import-csv.ts";

const [kind, source, date] = process.argv.slice(2);
if (!source) throw new Error(`Which file? pnpm ${kind}:json <list.csv>`);
if (kind === "balances" && !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  throw new Error("Balances as of which day? pnpm balances:json <list.csv> <YYYY-MM-DD>");
}

let text;
try {
  text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(source));
} catch (error) {
  if (!(error instanceof TypeError)) throw error;
  // Any other encoding would turn "Nicolò" into something else without a word.
  throw new Error(`${source} is not UTF-8: in Excel, save it as "CSV UTF-8"`);
}
const list = kind === "balances" ? { date, balances: balancesFromCsv(text) } : { people: peopleFromCsv(text) };
const target = `${source.replace(/\.csv$/i, "")}.json`;
writeFileSync(target, `${JSON.stringify({ dryRun: true, ...list }, null, 2)}\n`, { mode: 0o600 });
console.log(`${(list.balances ?? list.people).length} rows in ${target}`);
