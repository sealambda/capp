// `pnpm i18n:check`: every locale must have exactly the base locale's keys, with the same
// {placeholders} and no empty text. Paraglide compiles a catalog with holes without complaint.
import { readFileSync } from "node:fs";

type Catalog = Record<string, unknown>;

/** Works for plain strings and for variant (plural) messages alike: both keep `{name}` in their text. */
const placeholders = (value: unknown) =>
  [...new Set(Array.from(JSON.stringify(value).matchAll(/\{(\w+)\}/g), (match) => match[1]))].sort().join(", ");

const hasEmptyText = (value: unknown): boolean =>
  typeof value === "string"
    ? value.trim() === ""
    : typeof value === "object" && value !== null && Object.values(value).some(hasEmptyText);

/** Problems in `catalogs` measured against `baseLocale`; empty when they are consistent. */
export function checkMessages(catalogs: Record<string, Catalog>, baseLocale: string): string[] {
  const keys = (catalog: Catalog) => Object.keys(catalog).filter((key) => !key.startsWith("$"));
  const base = catalogs[baseLocale] ?? {};
  const problems: string[] = [];
  for (const [locale, catalog] of Object.entries(catalogs)) {
    for (const key of keys(catalog)) {
      if (hasEmptyText(catalog[key])) problems.push(`${locale}: "${key}" is empty`);
      if (!Object.hasOwn(base, key)) problems.push(`${locale}: "${key}" is not in ${baseLocale} (orphan)`);
      else if (placeholders(catalog[key]) !== placeholders(base[key])) {
        problems.push(
          `${locale}: "${key}" uses {${placeholders(catalog[key])}} but ${baseLocale} uses {${placeholders(base[key])}}`,
        );
      }
    }
    for (const key of keys(base)) {
      if (!Object.hasOwn(catalog, key)) problems.push(`${locale}: "${key}" is missing`);
    }
  }
  return problems;
}

/** The catalogs of every locale listed in `project.inlang/settings.json`. */
export function loadCatalogs() {
  const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
  const settings: { baseLocale: string; locales: string[] } = read("project.inlang/settings.json");
  const catalogs = Object.fromEntries(
    settings.locales.map((locale): [string, Catalog] => [locale, read(`messages/${locale}.json`)]),
  );
  return { catalogs, baseLocale: settings.baseLocale };
}

if (import.meta.main) {
  const { catalogs, baseLocale } = loadCatalogs();
  const problems = checkMessages(catalogs, baseLocale);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`Message catalogs are consistent (${Object.keys(catalogs).join(", ")})`);
}
