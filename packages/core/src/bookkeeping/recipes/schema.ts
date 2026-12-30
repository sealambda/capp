import { z } from "zod";
import type { RecipeModule } from "../../modules/types.ts";
import type { Book } from "./book.ts";

// A recipe is the fields a person fills in, and the function that posts them. The fields are data:
// they build the Zod schema, render the form, and give `post` its input type. What `post` may write is the `Book`; it computes no totals of its own.

/** True when the value at `path` is present (non-empty, non-zero, not false), or equals `is`; a missing one is false. */
export type Cond = { path: string; is?: string | number | boolean };

type FieldKind =
  | { type: "date" }
  /** `tag` narrows the picker to parties carrying it. */
  | { type: "party"; tag?: string }
  | { type: "boat" }
  | { type: "course" }
  /** A tenant-configured variant code from the course chosen in the sibling `course` field. */
  | { type: "course_variant"; course: string }
  /** Integer cents. `override` marks a price override, which needs `bk:price:override`. */
  | { type: "money"; allowZero?: boolean; override?: boolean }
  | { type: "int"; min: number; max: number }
  /** `price` lets the form show each option's price: of that tag, with the option as that condition. */
  | { type: "enum"; options: readonly string[]; price?: { tag: string; condition: string } }
  /** Codes of the organization's own card types, at least one; `price` as for `enum`. */
  | { type: "cards"; price: { tag: string; condition: string } }
  /** The code of a price of that tag, in force on the operation's date. */
  | { type: "price"; tag: string }
  | { type: "boolean" }
  | { type: "text" }
  /** An account code, picked by name; `accountType` / `fiscalNature` narrow the picker. */
  | {
      type: "account";
      accountType?: "asset" | "liability" | "equity" | "income" | "expense";
      fiscalNature?: "institutional" | "commercial";
    }
  /** Who paid, when it is not the beneficiary (a parent paying for a minor). */
  | { type: "payer" }
  /**
   * `[{ openItemId, amountCents }]` on open items of the party named by the sibling field `party`.
   * `startEmpty`: the form ticks nothing by itself, because taking everything is the exception.
   */
  | {
      type: "allocations";
      party: string;
      direction: "receivable" | "payable";
      controlAccount?: string;
      startEmpty?: boolean;
    }
  /** Ids of receivable open items of that party, each taken for its whole open amount. */
  | { type: "open_items"; party: string }
  | { type: "list"; min: number; max: number; uniqueBy?: string; fields: Record<string, Field> };

export type Field = FieldKind & {
  /** Never required. */
  optional?: boolean;
  /** Optional, but shown with the main fields instead of under "more details". */
  prominent?: boolean;
  /** Only relevant — shown, and required unless `optional` — when the condition holds. */
  when?: Cond;
  /** Always shown; required only when the condition holds. */
  requiredWhen?: Cond;
};

type Fields = Readonly<Record<string, Field>>;
export type AllocationInput = { openItemId: string; amountCents: number };
export type Payer = { name: string; taxCode?: string };

type ValueOf<F extends Field> = F extends { type: "money" | "int" }
  ? number
  : F extends { type: "boolean" }
    ? boolean
    : F extends { type: "enum"; options: readonly (infer Option)[] }
      ? Option
      : F extends { type: "cards" | "open_items" }
        ? string[]
        : F extends { type: "allocations" }
          ? AllocationInput[]
          : F extends { type: "payer" }
            ? Payer
            : F extends { type: "list"; fields: infer Row extends Fields }
              ? InputOf<Row>[]
              : string;

/** Fields that may be missing from a valid input: as in `objectSchema`, a condition counts as "may". */
type Maybe = { optional: true } | { when: Cond } | { requiredWhen: Cond };

/** What an input that passed the schema of those fields holds. */
type InputOf<F extends Fields> = { [K in keyof F as F[K] extends Maybe ? never : K]: ValueOf<F[K]> } & {
  [K in keyof F as F[K] extends Maybe ? K : never]?: ValueOf<F[K]> | undefined;
};

/** Directory records the operation creates; every value is the name of an input field. */
type EffectSpec =
  | { effect: "membership"; party: string; seasonYear: string; cards: string }
  | { effect: "issue_card"; membershipId: string; externalCardNumber: string }
  | { effect: "enrollment"; party: string; course: string; variant?: string }
  | { effect: "cancel_enrollment"; enrollmentId: string; party: string; when?: string }
  | { effect: "credit_revocations"; party: string; revocations: string }
  | { effect: "grant_removals"; party: string; course?: string; removals: string }
  | {
      effect: "boat_log";
      boat: string;
      instructor: string;
      activityType?: string;
      course?: string;
      participants: string;
      notes: string;
    };

/** Checks that need more than the input; a closed set, implemented in the service. */
type RuleSpec =
  | { rule: "unique_membership"; party: string; seasonYear: string; cards: string }
  | { rule: "active_membership"; party: string }
  | { rule: "card_issuable"; party: string; membershipId: string; federation: string }
  | { rule: "new_enrollment"; party: string; course: string; variant: string }
  /** Whoever comes along on an outing a course paid for must have one left in that bucket. */
  | { rule: "outings_left"; participants: string }
  /** Removing/converting outing credits cannot exceed remaining or used counts. */
  | { rule: "grant_removal_bounds"; party: string; course?: string; removals: string }
  | { rule: "held_deposit"; party: string; boat: string; amounts: string[] }
  | { rule: "instructor_monthly_cap"; party: string }
  /** Nobody's opening balances are recorded twice. */
  | { rule: "opened_once"; lines: string };

export type RecipeCategory = "outing" | "member_ops" | "treasury_ops";

export interface Recipe {
  recipeId: string;
  version: number;
  /** Which module owns this recipe (defaults to `"core"`, available to every organization). */
  module?: RecipeModule;
  /** Decides who may post or only draft it (see the `bk:<category>:*` policy rows). */
  category: RecipeCategory;
  /** The party field whose linked user "owns" the operation, for the policy's `own` rules. */
  ownerField?: string;
  /** True for non-financial operational adjustments that may commit zero journal postings. */
  allowNoPostings?: boolean;
  fields: Record<string, Field>;
  /** Writes the operation; its input has passed the schema and every record it names exists. */
  post(input: RecipeInput, book: Book): void;
  effects?: EffectSpec[];
  rules?: RuleSpec[];
}

/** A recipe whose `post` knows its input from its fields. */
export const defineRecipe = <const F extends Fields>(
  recipe: Omit<Recipe, "fields" | "post"> & { fields: F; post(input: InputOf<F>, book: Book): void },
): Recipe => recipe;

// ── Input validation ──

const isPresent = (value: unknown) =>
  value !== undefined &&
  value !== null &&
  value !== false &&
  value !== 0 &&
  value !== "" &&
  !(Array.isArray(value) && value.length === 0);

/** `resolve` reads the value at the condition's path: a sibling field's name. */
export const holds = (cond: Cond, resolve: (path: string) => unknown) =>
  cond.is === undefined ? isPresent(resolve(cond.path)) : (resolve(cond.path) ?? false) === cond.is;

const id = z.string().min(1).max(64);
const money = z.number().int().max(1_000_000_000);
const text = z.string().trim().min(1).max(500);

function fieldSchema(field: Field): z.ZodType {
  switch (field.type) {
    case "date":
      // The years the books can show: a date outside them is a typo that could not be found again.
      return z.iso.date().refine((date) => date >= "2000-01-01" && date <= "2100-12-31", "Date out of range");
    case "party":
    case "boat":
    case "course":
    case "course_variant":
    case "price":
      return id;
    case "money":
      return field.allowZero ? money.nonnegative() : money.positive();
    case "int":
      return z.number().int().min(field.min).max(field.max);
    case "enum":
      return z.enum(field.options as [string, ...string[]]);
    case "cards":
      return z
        .array(id)
        .min(1)
        .max(10)
        .refine((values) => new Set(values).size === values.length, { message: "Each card may appear only once" });
    case "boolean":
      return z.boolean();
    case "text":
      return text;
    case "account":
      return z.string().regex(/^\d{4}$/);
    case "payer":
      return z.object({
        name: z.string().trim().min(1).max(120),
        taxCode: z.string().trim().min(1).max(32).optional(),
      });
    case "allocations":
      return z.array(z.object({ openItemId: id, amountCents: money.positive() })).max(50);
    case "open_items":
      return z.array(id).min(1).max(50);
    case "list": {
      const { uniqueBy } = field;
      const list = z.array(objectSchema(field.fields)).min(field.min).max(field.max);
      return uniqueBy
        ? list.refine((rows) => new Set(rows.map((row) => row[uniqueBy])).size === rows.length, {
            message: `Each ${uniqueBy} may appear only once`,
          })
        : list;
    }
  }
}

function objectSchema(fields: Record<string, Field>) {
  const always = (field: Field) => !field.optional && !field.when && !field.requiredWhen;
  const shape = Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [
      name,
      always(field) ? fieldSchema(field) : fieldSchema(field).optional(),
    ]),
  );
  // Strict: a field a recipe no longer has (or a misspelt one) is refused, never dropped from what gets booked.
  return z.strictObject(shape).superRefine((value: Record<string, unknown>, context) => {
    for (const [name, field] of Object.entries(fields)) {
      const cond = field.optional ? undefined : (field.requiredWhen ?? field.when);
      if (cond && value[name] === undefined && holds(cond, (path) => value[path])) {
        context.addIssue({ code: "custom", path: [name], message: `${name} is required` });
      }
    }
  });
}

export type RecipeInput = Record<string, unknown>;

/** The Zod schema of a recipe's input, derived from its fields. */
export const buildInputSchema = (recipe: Recipe): z.ZodType<RecipeInput> => objectSchema(recipe.fields);
