import { z } from "zod";
import type { RecipeModule } from "../../modules/types.ts";
import type { AllocationKind } from "../types.ts";

// A recipe is data: the fields a person fills in, and the primitives those fields compile into.
// The same field metadata builds the Zod schema, renders the form and resolves an agent's
// free-text references. Values are computed with six bounded helpers (`lookupPrice`, `count`,
// `pricingRole`, `coalesce`, `when`, `forEach`) — there is deliberately no expression language.

/** True when the value at `path` is present (non-empty, non-zero, not false), or equals `is`. */
export type Cond = { path: string; is?: string | number | boolean };

type FieldKind =
  | { type: "date" }
  /** `tag` narrows the picker (and an agent's name lookup) to parties carrying it. */
  | { type: "party"; tag?: string }
  | { type: "boat" }
  | { type: "course" }
  /** Integer cents. `override` marks a price override, which needs `bk:price:override`. */
  | { type: "money"; allowZero?: boolean; override?: boolean }
  | { type: "int"; min: number; max: number }
  /** `price` lets the form show each option's price: of that tag, with the option as that condition. */
  | { type: "enum"; options: readonly string[]; price?: { tag: string; condition: string } }
  /** Multiple choices from `options`, e.g. composable membership cards. */
  | { type: "multi_enum"; options: readonly string[]; min?: number; price?: { tag: string; condition: string } }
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
   * `cap`: a sibling allocations field whose total this one never exceeds (a netting stops at what is owed).
   * `startEmpty`: the form ticks nothing by itself, because taking everything is the exception.
   */
  | {
      type: "allocations";
      party: string;
      direction: "receivable" | "payable";
      controlAccount?: string;
      cap?: string;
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

export type Expr =
  | { op: "const"; value: string | number | boolean }
  /** An input value: `date`, a loop variable (`p.party`), or a referenced record (`boat.name`). */
  | { op: "ref"; path: string }
  | PriceLookup
  | { op: "count"; path: string }
  | { op: "pricingRole"; party: Expr }
  | { op: "coalesce"; exprs: Expr[] };
/** A price of `tag`: the one `pick` names (a price field), or else the best fit for `facts` (see `choosePrice`). */
export type PriceLookup = {
  op: "lookupPrice";
  tag: string;
  facts: Record<string, Expr>;
  pick?: Expr;
  /** When true, missing facts/pick or no match resolves to `undefined` instead of throwing. */
  optional?: boolean;
};

/** Which open items a step settles. */
export type Settle =
  /** The charge emitted just before, in full. */
  | { mode: "last_charge" }
  /** Every charge emitted so far in this operation, in full. */
  | { mode: "all_charges" }
  /**
   * The `[{ openItemId, amountCents }]` list at `path`. Steps sharing a list consume it in order,
   * so a netting followed by a payment splits one list of payables between them.
   * `fifoDefault`: when the list is absent, the party's open items oldest first.
   */
  | { mode: "requests"; path: string; fifoDefault?: boolean }
  /** The party's open receivables, oldest first, as far as the amount goes. */
  | { mode: "fifo" }
  /** The open-item ids at `path`, each for everything still open on it. */
  | { mode: "items"; path: string };

export type Step =
  | {
      step: "charge";
      party: Expr;
      /**
       * Where amount, accounts, shares and VAT rate come from, unless the three below say otherwise.
       * Of several lookups, the first that finds a price.
       */
      price?: PriceLookup | PriceLookup[];
      /** Defaults to the price; a `coalesce(override, price)` here is how overrides are written. */
      amount?: Expr;
      incomeAccount?: Expr;
      /** Basis points (2200 = 22%), applied to commercial charges only. */
      vatRate?: Expr;
      /**
       * `by_role`: non-members are commercial customers (1210, VAT); everyone else institutional.
       * `commercial`: always a commercial sale, whoever buys.
       */
      routing: "institutional" | "by_role" | "commercial";
      /** Italian line text for statements and receipts; `{path}` placeholders are filled in. */
      description: string;
      dueDate?: Expr;
      boat?: Expr;
      course?: Expr;
      externalRef?: Expr;
    }
  | {
      step: "payment_received";
      party: Expr;
      method: Expr;
      amount?: Expr;
      fee?: Expr;
      counter: "receivables" | "deposit";
      settle?: Settle;
      /** Issue a receipt for what lands on members' receivables. */
      receipt?: boolean;
      payer?: Expr;
      boat?: Expr;
      externalRef?: Expr;
    }
  | {
      step: "accrual";
      party: Expr;
      description: string;
      /** Amount, expense and payable accounts come from the price rule… */
      price?: PriceLookup;
      /** …or from these three. */
      amount?: Expr;
      expenseAccount?: Expr;
      payableAccount?: string;
      nature?: Expr;
      boat?: Expr;
      externalRef?: Expr;
    }
  | {
      step: "payment_made";
      party?: Expr;
      method: Expr;
      /** Defaults to the total of what `settle` takes; a step that resolves to zero emits nothing. */
      amount?: Expr;
      counterAccount: Expr;
      settle?: Settle;
      nature?: Expr;
      boat?: Expr;
      externalRef?: Expr;
    }
  | {
      /** Less is owed than was booked: the payables `settle` names shrink, and the expenses behind them. */
      step: "payable_reduced";
      party: Expr;
      controlAccount: Expr;
      /** Less than all of what `settle` names; without it, all of it. */
      amount?: Expr;
      settle: Settle;
    }
  | {
      step: "transfer";
      from: Expr;
      to: Expr;
      amount?: Expr;
      fee?: Expr;
      kind?: AllocationKind;
      party?: Expr;
      /** Receivables the credit side settles; the amount defaults to their total. */
      settleFrom?: Settle;
      /** Payables the debit side settles, which must cover the whole amount. */
      settleTo?: Settle;
      /** When true (and `amount` omitted), net `min(remaining settleFrom, remaining settleTo)` leaving surplus queued. */
      capToTarget?: boolean;
      boat?: Expr;
      course?: Expr;
    }
  | {
      step: "journal_line";
      account: Expr;
      side: Expr;
      amount: Expr;
      nature?: Expr;
      party?: Expr;
      boat?: Expr;
      course?: Expr;
      externalRef?: Expr;
    }
  | { step: "when"; cond: Cond; then: Step[] }
  | { step: "forEach"; path: string; as: string; do: Step[] };

/** Directory records the operation creates; every value is the name of an input field. */
type EffectSpec =
  | { effect: "membership"; party: string; seasonYear: string; cardType?: string; cards?: string }
  | { effect: "enrollment"; party: string; course: string; track?: string }
  | { effect: "boat_log"; boat: string; instructor: string; participants: string; notes: string };

/** Checks that need more than the input; a closed set, implemented in the service. */
type RuleSpec =
  | { rule: "unique_membership"; party: string; seasonYear: string; cardType?: string; cards?: string }
  | { rule: "active_membership"; party: string; warnOnly?: boolean }
  | { rule: "held_deposit"; party: string; boat: string; amounts: string[] }
  | { rule: "instructor_monthly_cap"; party: string };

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
  fields: Record<string, Field>;
  steps: Step[];
  effects?: EffectSpec[];
  rules?: RuleSpec[];
}

// ── The helpers recipes are written with ──

export const ref = (path: string): Expr => ({ op: "ref", path });
export const val = (value: string | number | boolean): Expr => ({ op: "const", value });
export const lookupPrice = (
  tag: string,
  facts: Record<string, Expr>,
  pick?: Expr,
  optional?: boolean,
): PriceLookup => ({
  op: "lookupPrice",
  tag,
  facts,
  ...(pick ? { pick } : {}),
  ...(optional ? { optional } : {}),
});
export const count = (path: string): Expr => ({ op: "count", path });
export const pricingRole = (party: Expr): Expr => ({ op: "pricingRole", party });
export const coalesce = (...exprs: Expr[]): Expr => ({ op: "coalesce", exprs });
export const when = (cond: Cond, ...then: Step[]): Step => ({ step: "when", cond, then });
export const forEach = (path: string, as: string, ...body: Step[]): Step => ({ step: "forEach", path, as, do: body });

// ── Input validation ──

const isPresent = (value: unknown) =>
  value !== undefined &&
  value !== null &&
  value !== false &&
  value !== 0 &&
  value !== "" &&
  !(Array.isArray(value) && value.length === 0);

/** `resolve` reads the value at the condition's path: a sibling key for fields, a scope path for steps. */
export const holds = (cond: Cond, resolve: (path: string) => unknown) =>
  cond.is === undefined ? isPresent(resolve(cond.path)) : resolve(cond.path) === cond.is;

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
    case "price":
      return id;
    case "money":
      return field.allowZero ? money.nonnegative() : money.positive();
    case "int":
      return z.number().int().min(field.min).max(field.max);
    case "enum":
      return z.enum(field.options as [string, ...string[]]);
    case "multi_enum":
      return z
        .array(z.enum(field.options as [string, ...string[]]))
        .min(field.min ?? 1)
        .refine((values) => new Set(values).size === values.length, { message: "Each option may appear only once" });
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
  return z.object(shape).superRefine((value: Record<string, unknown>, context) => {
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
