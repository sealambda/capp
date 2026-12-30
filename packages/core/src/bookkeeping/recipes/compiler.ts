import { NotFoundError, ValidationError } from "../../errors.ts";
import { type CardTypeRule, computeCardValidity } from "../../membership/cards.ts";
import { UnbalancedEntryError } from "../errors.ts";
import type { ActivityRef, CourseRef, PartyFiscalContext } from "../ports.ts";
import type {
  Account,
  DomainEffect,
  OpenItemView,
  OperationSummary,
  OrgBookkeepingProfile,
  PriceRow,
} from "../types.ts";
import { createBook } from "./book.ts";
import type { Field, Payer, Recipe, RecipeInput } from "./schema.ts";

/** Everything a recipe needs to know about the world, loaded up front so compiling stays pure. */
export interface CompileContext {
  profile: OrgBookkeepingProfile;
  accounts: Account[];
  /** The prices in force on the operation's date. */
  prices: PriceRow[];
  /** Every party the input refers to, as of the operation's date. */
  parties: PartyFiscalContext[];
  /** Parties that price shares name by code (`UISP`) → their id. */
  partyIdsByCode: Record<string, string>;
  boats: ActivityRef[];
  courses: CourseRef[];
  /** The open items of those parties. */
  openItems: OpenItemView[];
  /** Organization's membership card definitions (validity periods, grace days, federation flag). */
  cardTypes: CardTypeRule[];
  newId: (prefix: string) => string;
}

export type CompiledOperation = Omit<ReturnType<ReturnType<typeof createBook>["written"]>, "totals" | "lastCharge"> & {
  occurredOn: string;
  effects: DomainEffect[];
  summary: OperationSummary;
};

/** The parties, boats and courses an input refers to, and whether it overrides a price. */
export function collectReferences(
  fields: Record<string, Field>,
  input: RecipeInput,
  found = { partyIds: new Set<string>(), boatIds: new Set<string>(), courseIds: new Set<string>(), override: false },
) {
  for (const [name, field] of Object.entries(fields)) {
    const value = input[name];
    if (value === undefined) continue;
    if (field.type === "party") found.partyIds.add(String(value));
    else if (field.type === "boat") found.boatIds.add(String(value));
    else if (field.type === "course") found.courseIds.add(String(value));
    else if (field.type === "money" && field.override) found.override = true;
    else if (field.type === "list")
      for (const row of value as RecipeInput[]) collectReferences(field.fields, row, found);
  }
  return found;
}

/**
 * (recipe, input, context) → the postings, open items, allocations and side effects of one
 * operation. Pure: same arguments (and id generator), same result. `input` must already have
 * passed the recipe's schema.
 */
export function compileOperation(recipe: Recipe, input: RecipeInput, context: CompileContext): CompiledOperation {
  const date = String(input.date);
  const { book, written } = createBook(recipe.recipeId, date, context);
  const cardTypes = new Map(context.cardTypes.map((card) => [card.code, card]));
  const accountsByCode = new Map(context.accounts.map((account) => [account.code, account]));

  function cardType(code: string) {
    const card = cardTypes.get(code);
    if (!card?.active) throw new NotFoundError(`Card type ${code} not found`);
    return card;
  }

  /** Every reference in the input must exist in this organization and be of the right kind. */
  function checkReferences(fields: Record<string, Field>, values: RecipeInput) {
    for (const [name, field] of Object.entries(fields)) {
      const value = values[name];
      if (value === undefined) continue;
      if (field.type === "party") book.party(String(value));
      else if (field.type === "cards") (value as string[]).forEach(cardType);
      else if (field.type === "boat") book.boat(String(value));
      else if (field.type === "course") book.course(String(value));
      else if (field.type === "course_variant") {
        const courseId = values[field.course];
        const course = typeof courseId === "string" ? book.course(courseId) : undefined;
        if (!course?.variants.some((variant) => variant.code === String(value))) {
          throw new ValidationError(`Variant "${value}" is not configured for this course`);
        }
      } else if (field.type === "account") {
        const account = accountsByCode.get(String(value));
        const typeOk = !field.accountType || account?.type === field.accountType;
        const natureOk = !field.fiscalNature || account?.defaultFiscalNature === field.fiscalNature;
        if (!account?.active || !typeOk || !natureOk) {
          throw new ValidationError(
            `"${value}" is not a${field.fiscalNature ? ` ${field.fiscalNature}` : ""} ${field.accountType ?? "valid"} account`,
          );
        }
      } else if (field.type === "list") {
        for (const row of value as RecipeInput[]) checkReferences(field.fields, row);
      }
    }
  }

  checkReferences(recipe.fields, input);
  recipe.post(input, book);
  const { totals, lastCharge, ...ledger } = written();
  if (ledger.postings.length === 0 && !recipe.allowNoPostings) throw new ValidationError("There is nothing to record");
  if (
    ledger.postings.length > 0 &&
    (ledger.postings.length < 2 || ledger.postings.reduce((sum, posting) => sum + posting.amountCents, 0) !== 0)
  ) {
    throw new UnbalancedEntryError();
  }

  const effects: DomainEffect[] = (recipe.effects ?? []).flatMap((spec): DomainEffect[] => {
    if (spec.effect === "membership") {
      const seasonYear = Number(input[spec.seasonYear]);
      const paidNow = Boolean(input.paidNow);
      return (input[spec.cards] as string[]).map(cardType).map((card) => {
        const validity = computeCardValidity(card, seasonYear, date);
        return {
          type: "membership",
          id: context.newId("mem"),
          partyId: String(input[spec.party]),
          seasonYear,
          cardType: card.code,
          validFrom: validity.validFrom,
          validTo: validity.validTo,
          graceUntil: validity.graceUntil,
          status: paidNow ? "active" : "pending_payment",
          federationStatus: card.federationPartyCode ? "to_issue" : "not_applicable",
        };
      });
    }
    if (spec.effect === "issue_card") {
      return [
        {
          type: "issue_card",
          membershipId: String(input[spec.membershipId]),
          externalCardNumber: String(input[spec.externalCardNumber]),
          issuedAt: Date.parse(`${date}T00:00:00.000Z`),
        },
      ];
    }
    if (spec.effect === "enrollment") {
      const variantVal = spec.variant ? input[spec.variant] : undefined;
      return [
        {
          type: "enrollment",
          id: context.newId("enr"),
          partyId: String(input[spec.party]),
          courseId: String(input[spec.course]),
          variant: typeof variantVal === "string" && variantVal ? variantVal : null,
          priceCents: lastCharge?.amountCents ?? null,
          outingGrants: book.course(String(input[spec.course])).outingGrants,
        },
      ];
    }
    if (spec.effect === "cancel_enrollment") {
      const enrollmentId = input[spec.enrollmentId];
      const shouldCancel = !spec.when || Boolean(input[spec.when]);
      if (typeof enrollmentId !== "string" || !enrollmentId || !shouldCancel) return [];
      return [{ type: "cancel_enrollment", enrollmentId, partyId: String(input[spec.party]) }];
    }
    if (spec.effect === "credit_revocations") {
      const rows = (input[spec.revocations] as RecipeInput[] | undefined) ?? [];
      return rows.map((row) => ({
        type: "outing_credit_adjustment",
        kind: "revoke",
        partyId: String(input[spec.party]),
        courseId: typeof row.course === "string" && row.course ? row.course : null,
        enrollmentId: typeof row.enrollmentId === "string" && row.enrollmentId ? row.enrollmentId : null,
        bucket: String(row.bucket),
        count: Number(row.count),
      }));
    }
    if (spec.effect === "grant_removals") {
      const rows = (input[spec.removals] as RecipeInput[] | undefined) ?? [];
      const courseId = spec.course && typeof input[spec.course] === "string" ? String(input[spec.course]) : null;
      return rows.flatMap((row) =>
        (
          [
            ["revoke", Number(row.revokeUnusedCount)],
            ["charge", Number(row.convertUsedCount)],
          ] as const
        )
          .filter(([, count]) => count > 0)
          .map(([kind, count]) => ({
            type: "outing_credit_adjustment" as const,
            kind,
            partyId: String(input[spec.party]),
            courseId,
            enrollmentId: typeof row.enrollmentId === "string" && row.enrollmentId ? row.enrollmentId : null,
            bucket: String(row.bucket),
            count,
          })),
      );
    }
    const rows = (input[spec.participants] as RecipeInput[] | undefined) ?? [];
    const activityType =
      spec.activityType && typeof input[spec.activityType] === "string"
        ? (String(input[spec.activityType]) as "course" | "maintenance" | "project" | "charter")
        : "course";
    const courseId = spec.course && typeof input[spec.course] === "string" ? String(input[spec.course]) : null;
    return [
      {
        type: "boat_log",
        id: context.newId("log"),
        boatId: String(input[spec.boat]),
        date,
        instructorPartyId: String(input[spec.instructor]),
        activityType,
        courseId,
        participantPartyIds: rows.map((row) => String(row.party)),
        parkedPartyIds: rows.filter((row) => row.parked).map((row) => String(row.party)),
        creditUses: rows
          .filter((row) => typeof row.creditBucket === "string" && row.creditBucket.length > 0)
          .map((row) => ({ partyId: String(row.party), bucket: String(row.creditBucket) })),
        notes: String(input[spec.notes] ?? ""),
      },
    ];
  });

  // Names instead of ids, counts instead of lists: what a one-sentence confirmation needs.
  const values: OperationSummary["values"] = { ...totals };
  for (const [name, field] of Object.entries(recipe.fields)) {
    const value = input[name];
    if (value === undefined) {
      if (field.type === "list") values[name] = 0;
      continue;
    }
    if (field.type === "party") values[name] = book.party(String(value)).party.displayName;
    else if (field.type === "boat") values[name] = book.boat(String(value)).name;
    else if (field.type === "course") values[name] = book.course(String(value)).name;
    else if (field.type === "course_variant") {
      const courseId = input[field.course];
      const course = typeof courseId === "string" ? book.course(courseId) : undefined;
      values[name] = course?.variants.find((variant) => variant.code === String(value))?.name ?? String(value);
    } else if (field.type === "account") values[name] = accountsByCode.get(String(value))?.name ?? "";
    else if (field.type === "payer") values[name] = (value as Payer).name;
    else if (field.type === "cards") values[name] = (value as string[]).map((code) => cardType(code).name).join(" + ");
    else if (Array.isArray(value)) values[name] = value.length;
    else values[name] = value as string | number | boolean;
  }

  // Aboard without being charged, or parked at the marina: the sentence says so.
  const included = effects.flatMap((effect) => (effect.type === "boat_log" ? effect.creditUses : [])).length;
  if (included > 0) values.included = included;
  const parked = effects.flatMap((effect) => (effect.type === "boat_log" ? effect.parkedPartyIds : [])).length;
  if (parked > 0) values.parked = parked;

  return { occurredOn: date, ...ledger, effects, summary: { recipeId: recipe.recipeId, values } };
}
