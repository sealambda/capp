import { z } from "zod";
import type { DirectoryService } from "../directory/service.ts";
import { NotFoundError, ValidationError } from "../errors.ts";
import { isRecipeModuleEnabled } from "../modules/index.ts";
import type { OrgModules } from "../modules/types.ts";
import { RECIPES } from "./recipes/registry.ts";
import type { Field } from "./recipes/schema.ts";
import type { BookkeepingService } from "./service.ts";

type PriceView = Awaited<ReturnType<BookkeepingService["listPrices"]>>[number];

// The task-shaped tools an AI agent (voice assistant, MCP client) works with. Each recipe is one
// tool; the agent may name people, boats, courses, prices and accounts in words, and an ambiguous name
// comes back as a question instead of a guess. The services must be built for an actor on the
// `mcp_agent` channel: whatever a tool records is then a draft a person approves.

/** Friendlier names for the tools agents use most; every other recipe is a tool named by its id. */
const TOOL_NAMES: Record<string, string> = {
  outing: "log_sailing_outing",
  member_payment: "record_member_payment",
  membership: "record_membership",
  expense: "record_expense",
};

const DESCRIPTIONS: Record<string, string> = {
  membership: "Record a membership card for a season, optionally paid on the spot.",
  course_enrollment: "Enrol a member in a course, optionally picking a variant or course price by code or name.",
  member_payment: "Record money received from a member or customer.",
  outing: "Log a sailing outing: boat, instructor, optional instructor reimbursement rate and participants.",
  boat_rental: "Record a boat rental, optionally with a security deposit.",
  expense: "Record an expense, paid now or owed to a supplier.",
  instructor_payment: "Pay an instructor what they are owed, netting what they owe.",
  commercial_sale: "Record a commercial sale to a customer, with VAT, paid now or invoiced.",
  supplier_payment: "Pay a supplier's open invoices.",
  supplier_reduction:
    "Lower what is owed to a supplier, e.g. a partner school's share for a student who dropped out, or an invoice lower than expected.",
  cash_deposit: "Record cash from the cash box deposited at the bank.",
  member_refund: "Credit or refund a member.",
  card_payout: "Record a card / app provider payout reaching the bank.",
  deposit_release: "Return or keep a security deposit.",
  federation_remittance: "Forward collected membership fees to a federation.",
  write_off: "Write off receivables that will not be collected.",
  manual_entry: "Record a manual balanced double-entry journal entry.",
};

const READ_TOOLS = [
  {
    name: "resolve_party",
    description: "Find who a name refers to. Returns exact, ambiguous (ask the user which one) or not_found.",
  },
  {
    name: "get_pickers",
    description: "List boats, courses, card types, expense and income categories and federations.",
  },
  {
    name: "list_prices",
    description: "List prices by code and name, with their tags and the dates they are in force.",
  },
];

const resolvePartyArgs = z.object({ query: z.string().max(120), filterTag: z.string().max(32).optional() });

type Named = { id?: string; code?: string; name: string };
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function createAgentTools(deps: {
  bookkeeping: BookkeepingService;
  directory: DirectoryService;
  /** When provided, only recipes enabled for the organization's active modules are exposed. */
  modules?: OrgModules | undefined;
}) {
  const { bookkeeping, directory, modules } = deps;
  const activeRecipes = () =>
    modules ? RECIPES.filter((recipe) => isRecipeModuleEnabled(modules, recipe.module)) : RECIPES;

  type Unresolved = { field: string; query: string; candidates: unknown[] };

  /** Replaces the names an agent used with ids, in place; what it cannot pin down is collected. */
  async function resolveNames(
    fields: Record<string, Field>,
    values: Record<string, unknown>,
    path: string,
    pickers: Awaited<ReturnType<BookkeepingService["getPickers"]>> & { prices: () => Promise<PriceView[]> },
    unresolved: Unresolved[],
  ) {
    const pick = (field: string, query: string, options: Named[], key: "id" | "code") => {
      // An id or a code is one record's; a name settles it only when no other record carries it.
      const exact = options.find((option) => [option.id, option.code].some((text) => text && sameText(text, query)));
      const named = options.filter((option) => sameText(option.name, query));
      const match = exact ?? (named.length === 1 ? named[0] : undefined);
      if (match) return match[key];
      unresolved.push({ field, query, candidates: named.length > 1 ? named : options });
      return query;
    };
    for (const [name, field] of Object.entries(fields)) {
      const value = values[name];
      const at = path ? `${path}.${name}` : name;
      if (field.type === "list" && Array.isArray(value)) {
        for (const [index, row] of value.entries()) {
          if (row && typeof row === "object") {
            await resolveNames(field.fields, row as Record<string, unknown>, `${at}.${index}`, pickers, unresolved);
          }
        }
      }
      if (field.type === "cards" && Array.isArray(value)) {
        const offered = pickers.cardTypes.filter((card) => card.active);
        values[name] = value.map((card, index) => pick(`${at}.${index}`, String(card), offered, "code"));
      }
      if (typeof value !== "string") continue;
      if (field.type === "boat") values[name] = pick(at, value, pickers.boats, "id");
      else if (field.type === "course") values[name] = pick(at, value, pickers.courses, "id");
      else if (field.type === "course_variant") {
        const courseId = values[field.course];
        const course = pickers.courses.find((candidate) => candidate.id === courseId);
        if (course) values[name] = pick(at, value, course.variants, "code");
      } else if (field.type === "price") {
        const offered = (await pickers.prices()).filter((price) => !price.retiredOn && price.tags.includes(field.tag));
        values[name] = pick(at, value, offered, "code");
      } else if (field.type === "account") {
        values[name] = pick(
          at,
          value,
          field.accountType === "expense"
            ? pickers.expenseAccounts
            : field.accountType === "income"
              ? pickers.incomeAccounts
              : pickers.allAccounts,
          "code",
        );
      } else if (field.type === "party" && !value.startsWith("pty_")) {
        const found = await directory.resolveParty({ query: value, filterTag: field.tag });
        const [only] = found.candidates;
        if (found.status === "exact" && only) values[name] = only.id;
        else unresolved.push({ field: at, query: value, candidates: found.candidates });
      }
    }
  }

  return {
    listTools: () => [
      ...READ_TOOLS.map((tool) => ({ ...tool, recipeId: null, fields: null })),
      ...activeRecipes().map((recipe) => ({
        name: TOOL_NAMES[recipe.recipeId] ?? recipe.recipeId,
        description: `${DESCRIPTIONS[recipe.recipeId] ?? recipe.recipeId} Saved as a draft for a person to approve.`,
        recipeId: recipe.recipeId,
        fields: recipe.fields,
      })),
    ],

    async callTool(call: { name: string; arguments: Record<string, unknown>; idempotencyKey: string }) {
      if (call.name === "resolve_party") {
        const args = resolvePartyArgs.safeParse(call.arguments);
        if (!args.success) throw new ValidationError(z.prettifyError(args.error));
        return { status: "ok" as const, result: await directory.resolveParty(args.data) };
      }
      if (call.name === "get_pickers") return { status: "ok" as const, result: await bookkeeping.getPickers() };
      if (call.name === "list_prices") return { status: "ok" as const, result: await bookkeeping.listPrices() };

      const recipe = activeRecipes().find((candidate) =>
        [candidate.recipeId, TOOL_NAMES[candidate.recipeId]].includes(call.name),
      );
      if (!recipe) throw new NotFoundError(`Unknown tool "${call.name}"`);
      const input = structuredClone(call.arguments);
      const unresolved: Unresolved[] = [];
      // Prices are read only if the recipe asks for one, and then once.
      let prices: Promise<PriceView[]> | undefined;
      const pickers = { ...(await bookkeeping.getPickers()), prices: () => (prices ??= bookkeeping.listPrices()) };
      await resolveNames(recipe.fields, input, "", pickers, unresolved);
      // Nothing is recorded until every name is settled.
      if (unresolved.length > 0) return { status: "needs_disambiguation" as const, unresolved };
      const { operation, warnings } = await bookkeeping.submit({
        recipeId: recipe.recipeId,
        input,
        idempotencyKey: call.idempotencyKey,
      });
      return { status: "recorded" as const, operation, warnings };
    },
  };
}
