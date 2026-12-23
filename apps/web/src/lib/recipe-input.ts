import type { AppRouterClient } from "@capp/api";
import { type Field, holds } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { thisYear, today } from "~/components/bookkeeping.tsx";
import { allocateInOrder } from "~/lib/money.ts";

export type Values = Record<string, unknown>;

export type Fields = Record<string, Field>;

type Catalog = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listRecipes"]>>;

export type Recipe = Catalog["recipes"][number];

type Pickers = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>;

type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];

export type Allocation = { openItemId: string; amountCents: number };

export type Shared = {
  orgSlug: string;
  catalog: Catalog;
  pickers: Pickers;
  /** The prices in force on the operation's date. */
  prices: Price[];
  officer: boolean;
  /** The recipe asks for an amount of money, which its ticked open items then share. */
  hasAmount: boolean;
  /** Recording was tried: from then on a required field left empty says so. */
  attempted: boolean;
  /** Prior enrolments in the selected course, shown as a hint under the price picker. */
  priorEnrollments?: number | undefined;
};

export const relevant = (field: Field, values: Values) => !field.when || holds(field.when, (path) => values[path]);

export const isEmpty = (value: unknown) =>
  value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

export function defaults(fields: Fields): Values {
  const values: Values = {};
  for (const [name, field] of Object.entries(fields)) {
    // An optional date (a due date) or number stays empty until someone fills it.
    if (field.type === "date" && !field.optional) values[name] = today();
    else if (field.type === "boolean") values[name] = false;
    // The only whole number a recipe asks for is a season year.
    else if (field.type === "int" && !field.optional) values[name] = thisYear();
    else if (field.type === "money" && field.allowZero) values[name] = 0;
    else if (field.type === "list") values[name] = Array.from({ length: field.min }, () => defaults(field.fields));
  }
  return values;
}

export const tickedCents = (allocations: unknown) =>
  Array.isArray(allocations)
    ? (allocations as Allocation[]).reduce((sum, allocation) => sum + allocation.amountCents, 0)
    : 0;

/** The items whose total the recipe's amount follows. */
export const itemsField = (fields: Fields) =>
  Object.entries(fields).find(([, field]) => field.type === "allocations")?.[0] ?? "";

/** What a required field left empty asks for, by its kind: the thing to do, where "required" only names the problem. */
export const askFor = (field: Field) => {
  switch (field.type) {
    case "date":
      return m.bk_missing_date();
    case "money":
      return m.bk_missing_amount();
    case "party":
      return m.bk_missing_person();
    case "cards":
    case "allocations":
    case "open_items":
      return m.bk_missing_some();
    case "boat":
    case "course":
    case "course_variant":
    case "account":
    case "enum":
    case "price":
      return m.bk_missing_choice();
    default:
      return m.validation_required();
  }
};

/** The required fields still empty, by the name the form knows them by: `date`, `participants[0].party`. */
export function missing(fields: Fields, values: Values, prefix = ""): string[] {
  return Object.entries(fields).flatMap(([name, field]) => {
    const value = values[name];
    if (!relevant(field, values)) return [];
    if (field.type === "list") {
      const rows = Array.isArray(value) ? (value as Values[]) : [];
      return rows.flatMap((row, index) => missing(field.fields, row, `${prefix}${name}[${index}].`));
    }
    const required = !field.optional && (!field.requiredWhen || holds(field.requiredWhen, (path) => values[path]));
    const blank = isEmpty(value) || (field.type === "money" && !field.allowZero && value === 0);
    return required && blank ? [`${prefix}${name}`] : [];
  });
}

/** Form state → recipe input: irrelevant and empty fields are left out, as the schema expects. */
export function clean(fields: Fields, values: Values): Values {
  const input: Values = {};
  for (const [name, field] of Object.entries(fields)) {
    const value = values[name];
    if (!relevant(field, values) || isEmpty(value)) continue;
    if (field.type === "list") {
      input[name] = (value as Values[]).map((row) => clean(field.fields, row));
    } else if (field.type === "payer") {
      const { name: payer = "", taxCode = "" } = value as { name?: string; taxCode?: string };
      if (payer.trim()) input[name] = { name: payer.trim(), ...(taxCode.trim() ? { taxCode: taxCode.trim() } : {}) };
    } else if (field.type === "allocations") {
      // With an amount typed, it is spread over the ticked items in order; whatever is left stays
      // as credit. Nothing ticked is sent as nothing: the server then settles oldest first.
      const budget = typeof values.amountCents === "number" ? values.amountCents : Number.POSITIVE_INFINITY;
      const allocations = allocateInOrder(value as Allocation[], budget);
      if (allocations.length > 0) input[name] = allocations;
    } else {
      input[name] = typeof value === "string" ? value.trim() : value;
    }
  }
  return input;
}
