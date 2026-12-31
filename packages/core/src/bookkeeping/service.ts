import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.ts";
import { type CardTypeRule, defaultSeasonYear } from "../membership/cards.ts";
import { isRecipeModuleEnabled, orgModulesSchema, resolveModules } from "../modules/index.ts";
import { type Actor, authorize, can } from "../rbac.ts";
import {
  DraftOutdatedError,
  DuplicateMembershipError,
  IdempotencyConflictError,
  NoOutingsLeftError,
  PeriodClosedError,
  rethrowLedgerError,
} from "./errors.ts";
import type {
  ActivityRef,
  BookkeepingRepo,
  CoursesPort,
  FleetPort,
  OperationFilter,
  OrgProfilePort,
  PartyDirectoryPort,
  PartyRef,
} from "./ports.ts";
import { buildSplits, type priceInput, type pricePatch, priceView, sharesOf } from "./prices.ts";
import { ACCOUNT } from "./primitives.ts";
import { buildReceipt, receiptDocument } from "./receipts.ts";
import {
  type CompileContext,
  type CompiledOperation,
  collectReferences,
  compileOperation,
} from "./recipes/compiler.ts";
import { findRecipe, RECIPES } from "./recipes/registry.ts";
import { buildInputSchema, type Recipe, type RecipeCategory, type RecipeInput } from "./recipes/schema.ts";
import {
  computeActivityExtract,
  computeCashBasisRendiconto,
  computePartyStatement,
  computeRegistroIvaMinori,
  creditSources,
} from "./statements.ts";
import {
  type AllocationRow,
  type CommitPlan,
  fiscalYearBounds,
  fiscalYearOf,
  hasTag,
  type MoneyCents,
  type OperationRow,
  type OperationSummary,
  type OrgBookkeepingProfile,
  type PriceRow,
  type PriceShare,
  parseJson,
  todayInTimeZone,
  type VoidPlan,
} from "./types.ts";

const profileOverrides = z
  .object({
    tags: z.array(z.string()),
    legalName: z.string(),
    legalAddress: z.string(),
    taxCode: z.string(),
    vatNumber: z.string(),
    fiscalYearStartMonth: z.number().int().min(1).max(12),
    currency: z.string().min(3).max(3),
    timeZone: z.string().min(1).max(64),
    sport: z.string().max(80),
    cashLimitCents: z.number().int().nonnegative().nullable(),
    instructorMonthlyCapCents: z.number().int().nonnegative().nullable(),
    commercialCeilingCents: z.number().int().nonnegative().nullable(),
    bankTransfer: z
      .object({
        iban: z.string().trim().max(40).optional(),
        accountHolder: z.string().trim().max(120).optional(),
        bankName: z.string().trim().max(120).optional(),
      })
      .optional(),
    legalDocs: z
      .object({
        statuteUrl: z.string().trim().max(500).optional(),
        privacyPolicyUrl: z.string().trim().max(500).optional(),
        privacyNoticeVersion: z.string().trim().max(40).optional(),
      })
      .optional(),
  })
  .partial();

const optionalHttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value === "" || /^https?:\/\/.+/i.test(value), "Must be an http(s) URL");

/**
 * What the club says of itself: who it legally is (as its receipts print it), where members pay, and
 * its documents. An empty field means none.
 */
export const clubSettingsInput = z.object({
  legalName: z.string().trim().max(160),
  legalAddress: z.string().trim().max(200),
  taxCode: z.string().trim().toUpperCase().max(32),
  vatNumber: z.string().trim().toUpperCase().max(32),
  bankTransfer: z.object({
    iban: z.string().trim().max(40),
    accountHolder: z.string().trim().max(120),
    bankName: z.string().trim().max(120),
  }),
  legalDocs: z.object({
    statuteUrl: optionalHttpUrl,
    privacyPolicyUrl: optionalHttpUrl,
    privacyNoticeVersion: z.string().trim().max(32),
  }),
});

/** Resolves an organization's jurisdiction + activity modules and applies `metadata.bookkeeping` overrides. */
export function parseOrgProfile(organization: { name: string; metadata: string | null } | undefined) {
  let metadata: Record<string, unknown> = {};
  if (organization?.metadata) {
    try {
      const parsed: unknown = JSON.parse(organization.metadata);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch (error) {
      console.warn("Ignoring invalid organization metadata JSON", String(error));
    }
  }
  const modulesResult = orgModulesSchema.safeParse(metadata.modules ?? {});
  if (!modulesResult.success) {
    console.warn("Ignoring invalid organization.metadata.modules", z.prettifyError(modulesResult.error));
  }
  const resolved = resolveModules(modulesResult.success ? modulesResult.data : undefined);
  const { jurisdiction } = resolved;
  const profile: OrgBookkeepingProfile = {
    tags: [...jurisdiction.tags],
    legalName: organization?.name ?? "",
    fiscalYearStartMonth: jurisdiction.fiscalYearStartMonth,
    modules: resolved.config,
    currency: jurisdiction.currency,
    timeZone: jurisdiction.timeZone,
    sport: resolved.defaultSport,
    cashLimitCents: jurisdiction.cashLimitCents,
    instructorMonthlyCapCents: jurisdiction.collaboratorMonthlyCapCents,
    commercialCeilingCents: jurisdiction.commercialCeilingCents,
    receipt: jurisdiction.receipt,
  };
  if (metadata.bookkeeping !== undefined) {
    const overridesResult = profileOverrides.safeParse(metadata.bookkeeping);
    if (overridesResult.success) {
      // Drop absent keys: `undefined` must not replace a module default.
      Object.assign(profile, JSON.parse(JSON.stringify(overridesResult.data)));
    } else {
      console.warn("Ignoring invalid organization.metadata.bookkeeping", z.prettifyError(overridesResult.error));
    }
  }
  return profile;
}

const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);

/** Same value, same string, whatever order the keys arrived in. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, nested: unknown) =>
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1)))
      : nested,
  );

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createBookkeepingService(deps: {
  actor: Actor;
  repo: BookkeepingRepo;
  directory: PartyDirectoryPort;
  fleet: FleetPort;
  courses: CoursesPort;
  profile: OrgProfilePort;
  cardTypes: {
    listCardTypes(activeOnly?: boolean): Promise<CardTypeRule[]>;
    getMembershipById?(membershipId: string): Promise<{
      id: string;
      partyId: string;
      cardType: string;
      seasonYear: number;
      status: "pending_payment" | "active" | "voided";
      federationStatus: "not_applicable" | "to_issue" | "issued";
    } | null>;
  };
  newId: (prefix: string) => string;
  now?: () => number;
}) {
  const { actor, repo, directory, fleet, courses: catalog, newId } = deps;
  const now = deps.now ?? Date.now;
  const organization = { organizationId: actor.organizationId };
  /** A resource "owned" by a user, for the policy's `own` rules. */
  const ownedBy = (userId: string | null | undefined) => ({
    ...organization,
    ...(userId ? { createdById: userId } : {}),
  });
  /** Today's business date where the organization is. */
  const today = (profile: OrgBookkeepingProfile) => todayInTimeZone(profile.timeZone, now());
  const assertRecipeEnabled = (profile: OrgBookkeepingProfile, recipe: Recipe) => {
    if (!isRecipeModuleEnabled(profile.modules, recipe.module)) {
      throw new ForbiddenError(`Recipe "${recipe.recipeId}" is not enabled for this organization`);
    }
  };

  /** An agent proposes, a person disposes: everything but saving a draft needs a human. */
  function requirePerson() {
    if (actor.channel === "mcp_agent") throw new ForbiddenError("An agent may only save drafts");
  }

  async function find(id: string) {
    const operation = await repo.findOperation({ id });
    if (!operation) throw new NotFoundError("Operation not found");
    return operation;
  }

  const view = (operation: OperationRow, receiptId: string | null = null) => ({
    id: operation.id,
    recipeId: operation.recipeId,
    recipeVersion: operation.recipeVersion,
    status: operation.status,
    occurredOn: operation.occurredOn,
    channel: operation.channel,
    createdByUserId: operation.createdByUserId,
    createdAt: operation.createdAt,
    postedAt: operation.postedAt,
    voidedAt: operation.voidedAt,
    voidReason: operation.voidReason,
    input: parseJson<RecipeInput>(operation.inputPayloadJson),
    summary: parseJson<OperationSummary>(operation.summaryJson),
    receiptId,
  });

  const withReceipt = async (operation: OperationRow) =>
    view(operation, (await repo.findReceipt({ operationId: operation.id }))?.id ?? null);

  function parseInput(recipe: Recipe, input: unknown) {
    const parsed = buildInputSchema(recipe).safeParse(input);
    if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
    return parsed.data;
  }

  async function loadContext(recipe: Recipe, input: RecipeInput): Promise<CompileContext> {
    const date = String(input.date);
    const references = collectReferences(recipe.fields, input);
    const partyIds = [...references.partyIds];
    const [profile, accounts, prices, parties, boats, courses, openItems, cardTypes] = await Promise.all([
      deps.profile.getProfile(),
      repo.listAccounts(),
      repo.listPrices(date),
      Promise.all(partyIds.map((id) => directory.getPartyFiscalContext(id, date))),
      Promise.all([...references.boatIds].map((id) => fleet.getBoat(id))),
      Promise.all([...references.courseIds].map((id) => catalog.getCourse(id))),
      partyIds.length > 0 ? repo.listOpenItems({ partyIds }) : [],
      deps.cardTypes.listCardTypes(),
    ]);
    // Some price shares name their party by code: the federations, so two or three at most.
    const codes = new Set(
      prices.flatMap((price) => sharesOf(price).flatMap((share) => ("partyCode" in share ? share.partyCode : []))),
    );
    const byCode = await Promise.all(
      [...codes].map(async (code) => [code, await directory.getPartyByCode(code)] as const),
    );
    return {
      profile,
      accounts,
      prices,
      parties: parties.flatMap((party) => party ?? []),
      partyIdsByCode: Object.fromEntries(byCode.flatMap(([code, party]) => (party ? [[code, party.id]] : []))),
      boats: boats.flatMap((boat) => boat ?? []),
      courses: courses.flatMap((course) => course ?? []),
      openItems,
      cardTypes,
      newId,
    };
  }

  /** What this actor may do with a recipe of that category, "owned" by that user. */
  function access(category: RecipeCategory, ownerUserId: string | null | undefined): "post" | "draft" | "none" {
    const resource = ownedBy(ownerUserId);
    const post = can(actor, `bk:${category}:post`, resource);
    // Outings have no draft-only role: whoever may post one may also leave it as a draft.
    const draft = category === "outing" ? post : can(actor, `bk:${category}:draft`, resource);
    if (post && actor.channel !== "mcp_agent") return "post";
    return post || draft ? "draft" : "none";
  }

  /** Shares as they are stored: a federation's is collected on its behalf, a supplier's is a cost of ours. */
  const toShares = (shares: Record<string, MoneyCents>): Promise<PriceShare[]> =>
    Promise.all(
      Object.entries(shares)
        .filter(([, amountCents]) => amountCents !== 0)
        .map(async ([partyId, amountCents]) => {
          const tags = (await directory.getPartyById(partyId))?.tags ?? [];
          if (tags.includes("federation")) return { accountCode: ACCOUNT.payablesFederations, partyId, amountCents };
          if (tags.includes("supplier")) return { accountCode: ACCOUNT.partnerServices, partyId, amountCents };
          throw new ValidationError("A share goes to a federation or a supplier");
        }),
    );

  /** How this actor sees those prices: what a supplier costs the club is for officers and auditors only. */
  async function priceViewer(prices: PriceRow[]) {
    const seesCosts = can(actor, "bk:prices:manage", organization) || can(actor, "bk:books:read", organization);
    const visible = (share: PriceShare) => seesCosts || share.accountCode === ACCOUNT.payablesFederations;
    const keyOf = (share: PriceShare) => ("partyId" in share ? share.partyId : share.partyCode);
    const shares = new Map(
      prices
        .flatMap(sharesOf)
        .filter(visible)
        .map((share) => [keyOf(share), share]),
    );
    const parties = new Map(
      await Promise.all(
        [...shares].map(async ([key, share]) => {
          const party = "partyId" in share ? directory.getPartyById(key) : directory.getPartyByCode(key);
          return [key, (await party) ?? undefined] as const;
        }),
      ),
    );
    return (price: PriceRow) => priceView(price, (share) => (visible(share) ? parties.get(keyOf(share)) : undefined));
  }

  /** The checks a recipe declares that need more than its input. Returns non-blocking warnings. */
  async function runRules(recipe: Recipe, input: RecipeInput, context: CompileContext, compiled: CompiledOperation) {
    const warnings: string[] = [];
    for (const rule of recipe.rules ?? []) {
      if (rule.rule === "outings_left") {
        const rows = (input[rule.participants] as RecipeInput[] | undefined) ?? [];
        const uses = rows.flatMap((row) =>
          typeof row.creditBucket === "string" && row.creditBucket.length > 0
            ? [{ partyId: String(row.party), bucket: String(row.creditBucket) }]
            : [],
        );
        if (uses.length > 0) {
          // shortcut: read before the batch writes, so two outings recorded at the same instant could
          // both take the last one; make it a trigger if the count ever goes below zero in practice.
          const balances = await catalog.outingBalances([...new Set(uses.map((use) => use.partyId))]);
          for (const { partyId, bucket } of uses) {
            const left = balances[partyId]?.find((entry) => entry.bucket === bucket)?.remaining ?? 0;
            if (left < 1) throw new NoOutingsLeftError();
          }
        }
        continue;
      }
      if (rule.rule === "grant_removal_bounds") {
        const partyId = String(input[rule.party]);
        const rows = (input[rule.removals] as RecipeInput[] | undefined) ?? [];
        if (rows.length === 0) continue;
        const balances = (await catalog.outingBalances([partyId]))[partyId] ?? [];
        for (const row of rows) {
          const bucket = String(row.bucket);
          const enrollmentId = row.enrollmentId || null;
          const courseId = row.course || (rule.course && input[rule.course]) || null;
          const revokeUnused = Number(row.revokeUnusedCount ?? row.count ?? 0);
          const convertUsed = Number(row.convertUsedCount ?? 0);
          const entry = balances.find((candidate) => candidate.bucket === bucket);
          if (!entry) throw new ValidationError(`No outing credits found in bucket "${bucket}"`);
          const grants = entry.grants.filter((grant) =>
            enrollmentId ? grant.enrollmentId === enrollmentId : !courseId || grant.courseId === courseId,
          );
          // Takes them off the balance just read, so the next row naming the same credits finds what is left.
          const take = (kind: "remaining" | "used", count: number) => {
            const inGrants = sum(grants.map((grant) => grant[kind]));
            const available = enrollmentId || courseId ? Math.min(entry[kind], inGrants) : entry[kind];
            if (count > available) {
              throw new ValidationError(
                kind === "remaining"
                  ? `Only ${available} unused "${bucket}" outings remain, cannot revoke ${count}`
                  : `Only ${available} used "${bucket}" outings exist, cannot convert ${count}`,
              );
            }
            entry[kind] -= count;
            let rest = count;
            for (const grant of grants) {
              const taken = Math.min(rest, grant[kind]);
              grant[kind] -= taken;
              rest -= taken;
            }
          };
          take("remaining", revokeUnused);
          take("used", convertUsed);
        }
        continue;
      }
      if (rule.rule === "card_issuable") {
        const membershipId = String(input[rule.membershipId]);
        const partyId = String(input[rule.party]);
        const federationPartyId = String(input[rule.federation]);
        const membership = await deps.cardTypes.getMembershipById?.(membershipId);
        if (!membership || membership.partyId !== partyId) {
          throw new NotFoundError("Active federation card not found");
        }
        if (membership.status !== "active") {
          throw new ValidationError("Only paid active cards can be issued");
        }
        if (membership.federationStatus !== "to_issue") {
          throw new ConflictError("This federation card has already been issued");
        }
        const cardRule = context.cardTypes.find((c) => c.code === membership.cardType);
        const fedParty = context.parties.find((entry) => entry.party.id === federationPartyId)?.party;
        if (cardRule?.federationPartyCode && fedParty?.code && cardRule.federationPartyCode !== fedParty.code) {
          throw new ValidationError("Card federation does not match selected federation");
        }
        continue;
      }
      if (rule.rule === "opened_once") {
        // The same list sent again, corrected or not, would double what everyone on it owes.
        const earlier = await repo.listOperations({ recipeId: recipe.recipeId, status: "posted" });
        const opened = new Set(
          earlier.flatMap((operation) =>
            (parseJson<RecipeInput>(operation.inputPayloadJson)[rule.lines] as RecipeInput[]).map((line) => line.party),
          ),
        );
        const again = context.parties.flatMap(({ party }) => (opened.has(party.id) ? party.displayName : []));
        if (again.length > 0) {
          throw new ConflictError(`Opening balances are already recorded for ${again.join(", ")}`);
        }
        continue;
      }
      const partyId = String(input[rule.party]);
      if (rule.rule === "unique_membership") {
        const seasonYear = Number(input[rule.seasonYear]);
        for (const cardType of input[rule.cards] as string[]) {
          // A card sold after its season's end date lasts through the next one: same card, other year.
          const card = compiled.effects.find((effect) => effect.type === "membership" && effect.cardType === cardType);
          const validTo = card?.type === "membership" ? card.validTo : undefined;
          if (await directory.hasMembership(partyId, seasonYear, cardType, validTo)) {
            throw new DuplicateMembershipError();
          }
        }
      } else if (rule.rule === "active_membership") {
        if (!context.parties.find((entry) => entry.party.id === partyId)?.isActiveMember) {
          warnings.push("MEMBERSHIP_NOT_ACTIVE");
        }
      } else if (rule.rule === "new_enrollment") {
        // Not refused: a course may be paid by the day. Most often, though, it is the second half
        // of a course being charged as if it were the first.
        const variant = input[rule.variant] ?? null;
        const same = (await catalog.listEnrollments(partyId)).some(
          (row) => row.sourceOperationId && row.courseId === input[rule.course] && row.variant === variant,
        );
        if (same) warnings.push("ALREADY_ENROLLED");
      } else if (rule.rule === "held_deposit") {
        const deposits = new Set(
          context.accounts.filter((account) => account.subledgerKind === "deposit").map((account) => account.id),
        );
        const balances = await repo.sumPostings({ partyId, boatId: String(input[rule.boat]) });
        const held = -sum(balances.filter((row) => deposits.has(row.accountId)).map((row) => row.sumCents));
        const wanted = sum(rule.amounts.map((name) => Number(input[name] ?? 0)));
        if (wanted <= 0 || wanted > held) {
          throw new ValidationError(`${held} cents of deposit are held for this boat, not ${wanted}`);
        }
      } else {
        const capCents = context.profile.instructorMonthlyCapCents;
        if (capCents === null) continue;
        // Reimbursements only (2010), as the meter on the instructor's statement counts them:
        // what the same person is paid as a supplier is not under the cap.
        const month = compiled.occurredOn.slice(0, 7);
        const control = context.accounts.find((account) => account.code === ACCOUNT.payablesInstructors)?.id;
        const reimbursements = new Set(
          context.openItems.filter((item) => item.controlAccountId === control).map((item) => item.id),
        );
        const earlier = await repo.listAllocations({ partyId, from: `${month}-01`, to: `${month}-31` });
        const settled =
          sum(
            earlier
              .filter((row) => row.controlAccountId === control && row.kind !== "write_off")
              .map((row) => row.amountCents),
          ) +
          sum(compiled.allocations.filter((row) => reimbursements.has(row.openItemId)).map((row) => row.amountCents));
        if (settled > capCents) warnings.push("INSTRUCTOR_MONTHLY_CAP_EXCEEDED");
      }
    }
    return warnings;
  }

  /** Validates, authorizes and compiles an input: everything short of writing it. */
  async function prepare(recipe: Recipe, input: RecipeInput) {
    const context = await loadContext(recipe, input);
    assertRecipeEnabled(context.profile, recipe);
    const ownerPartyId = recipe.ownerField ? input[recipe.ownerField] : undefined;
    const owner = context.parties.find((entry) => entry.party.id === ownerPartyId)?.party;
    const mode = access(recipe.category, owner?.userId);
    if (mode === "none") throw new ForbiddenError(`Role "${actor.role}" cannot record ${recipe.recipeId}`);
    if (collectReferences(recipe.fields, input).override) authorize(actor, "bk:price:override", organization);
    const compiled = compileOperation(recipe, input, context);
    const warnings = await runRules(recipe, input, context, compiled);
    return { context, compiled, warnings, mode };
  }

  /** Posts a compiled operation atomically. Returns the id of the receipt it issued, if any. */
  async function commit(
    operation: OperationRow,
    compiled: CompiledOperation,
    context: CompileContext,
    promoteDraft: boolean,
  ) {
    const { receipt } = compiled;
    const beneficiary = context.parties.find((entry) => entry.party.id === receipt?.beneficiaryPartyId)?.party;
    const plan: CommitPlan = {
      operation,
      promoteDraft,
      entry:
        compiled.postings.length > 0
          ? {
              id: operation.journalEntryId ?? newId("jrn"),
              fiscalYear: fiscalYearOf(compiled.occurredOn, context.profile.fiscalYearStartMonth),
              entryDate: compiled.occurredOn,
              narration: operation.recipeId,
            }
          : null,
      postings: compiled.postings,
      openItems: compiled.openItems,
      allocations: compiled.allocations.map((allocation) => ({ ...allocation, settlementOperationId: operation.id })),
      receipt:
        receipt && beneficiary
          ? buildReceipt(context.profile, { ...receipt, id: newId("rcp"), issueDate: compiled.occurredOn, beneficiary })
          : null,
      effects: compiled.effects,
    };
    await repo.commitPlan(plan).catch(rethrowLedgerError);
    return plan.receipt?.id ?? null;
  }

  const snapshot = (compiled: CompiledOperation) => ({
    priceSnapshotJson: JSON.stringify(compiled.priceSnapshot),
    paymentMetaJson: compiled.paymentMeta ? JSON.stringify(compiled.paymentMeta) : null,
    summaryJson: JSON.stringify(compiled.summary),
  });

  /** A closed year's figures are final: nothing may be dated into it any more. */
  async function assertPeriodOpen(date: string) {
    const periods = await repo.listPeriods();
    if (periods.some((period) => period.status === "closed" && period.startsOn <= date && date <= period.endsOn)) {
      throw new PeriodClosedError();
    }
  }

  /** A fiscal year's bounds, with the accounts and the active postings its reports are computed from. */
  async function fiscalYearLedger(year: number) {
    const profile = await deps.profile.getProfile();
    const { startsOn: from, endsOn: to } = fiscalYearBounds(year, profile.fiscalYearStartMonth);
    const [accounts, postings] = await Promise.all([
      repo.listAccounts(),
      repo.listPostings({ from, to, activeOnly: true }),
    ]);
    return { from, to, accounts, postings };
  }

  const liquidCents = (balances: { accountId: string; sumCents: number }[], liquid: Set<string>) =>
    sum(balances.filter((row) => liquid.has(row.accountId)).map((row) => row.sumCents));

  return {
    /**
     * The short lists a recipe's form picks from: boats and courses still in use, categories,
     * federations, and the caller's own party (an instructor logging an outing).
     */
    async getPickers() {
      authorize(actor, "directory:read", organization);
      const profile = await deps.profile.getProfile();
      const [boats, cardTypes, courses, accounts, federations, self] = await Promise.all([
        fleet.listBoats(),
        deps.cardTypes.listCardTypes(),
        catalog.listCourses(),
        repo.listAccounts(),
        directory.searchParties({ query: "", filterTag: "federation", activeMemberOn: today(profile), limit: 50 }),
        directory.getPartyByUserId(actor.userId),
      ]);
      const inUse = (rows: (ActivityRef & { active: boolean })[]) =>
        rows.filter((row) => row.active).map(({ id, code, name }) => ({ id, code, name }));
      const coursesInUse = courses
        .filter((row) => row.active)
        .map(
          ({
            id,
            code,
            name,
            kind,
            beneficiaryPartyId,
            startDate,
            defaultPriceCode,
            defaultPriceCents,
            defaultAccountCode,
            variants,
            outingGrants,
          }) => ({
            id,
            code,
            name,
            kind,
            beneficiaryPartyId,
            startDate,
            defaultPriceCode,
            defaultPriceCents,
            defaultAccountCode,
            variants,
            outingGrants,
          }),
        );
      const accountsOf = (type: "expense" | "income") =>
        accounts
          .filter((account) => account.active && account.type === type)
          .map(({ code, name, defaultFiscalNature }) => ({ code, name, fiscalNature: defaultFiscalNature }));
      const payableAccounts = accounts
        .filter((account) => account.active && account.type === "liability" && account.subledgerKind === "ap")
        .map(({ code, name }) => ({ code, name }));
      const allAccounts = accounts
        .filter((account) => account.active)
        .map(({ code, name, type, defaultFiscalNature }) => ({
          code,
          name,
          type,
          fiscalNature: defaultFiscalNature,
        }));
      // Never the tax code.
      const view = ({ id, kind, displayName, birthYear, tags }: PartyRef) => ({
        id,
        kind,
        displayName,
        birthYear,
        tags,
      });
      return {
        boats: inUse(boats),
        courses: coursesInUse,
        /** The retired ones too: cards of theirs are still around, and need a name. */
        cardTypes: cardTypes.map(({ code, name, active }) => ({ code, name, active })),
        /** The season a card sold today is for, the same one the join form and the member area propose. */
        defaultSeasonYear: defaultSeasonYear(
          cardTypes.filter((card) => card.active),
          today(profile),
        ),
        expenseAccounts: accountsOf("expense"),
        incomeAccounts: accountsOf("income"),
        payableAccounts,
        allAccounts,
        federations: federations.map((fed) => ({ ...view(fed), code: fed.code ?? null })),
        self: self ? view(self) : null,
      };
    },

    /** The operations this actor can record, filtered by the organization's active modules. */
    async listRecipes() {
      authorize(actor, "directory:read", organization);
      const [profile, accounts, pinnedRecipes] = await Promise.all([
        deps.profile.getProfile(),
        repo.listAccounts(),
        repo.getUserPreferences(actor.userId),
      ]);
      const treasury = access("treasury_ops", actor.userId) !== "none";
      const cash = accounts.find((account) => account.code === ACCOUNT.cash)?.id;
      return {
        recipes: RECIPES.filter((recipe) => isRecipeModuleEnabled(profile.modules, recipe.module)).map(
          ({ recipeId, version, category, fields }) => ({
            recipeId,
            version,
            category,
            fields,
            access: access(category, actor.userId),
          }),
        ),
        pinnedRecipes,
        /** What is in the cash box, for whoever deposits it at the bank. */
        cashBoxCents: treasury
          ? ((await repo.sumPostings({})).find((row) => row.accountId === cash)?.sumCents ?? 0)
          : null,
      };
    },

    /** Saves this user's pinned booking operations for this organization (`null` resets to defaults). */
    async updatePinnedRecipes(recipeIds: string[] | null) {
      authorize(actor, "directory:read", organization);
      if (recipeIds === null) {
        return { pinnedRecipes: await repo.saveUserPreferences(actor.userId, null) };
      }
      const profile = await deps.profile.getProfile();
      const allowed = new Set(
        RECIPES.filter(
          (recipe) =>
            isRecipeModuleEnabled(profile.modules, recipe.module) && access(recipe.category, actor.userId) !== "none",
        ).map((recipe) => recipe.recipeId),
      );
      const cleaned = [...new Set(recipeIds.filter((id) => allowed.has(id)))];
      return { pinnedRecipes: await repo.saveUserPreferences(actor.userId, cleaned) };
    },

    /**
     * Records an operation: posted at once if the actor may post it, saved as a draft otherwise
     * (always, for an agent). Retrying with the same key returns the first result.
     */
    async submit(request: { recipeId: string; input: unknown; idempotencyKey: string }) {
      const recipe = findRecipe(request.recipeId);
      if (!recipe) throw new NotFoundError(`Unknown recipe "${request.recipeId}"`);
      const input = parseInput(recipe, request.input);
      const payloadHash = await sha256(`${recipe.recipeId}\n${canonical(input)}`);
      // A key is its maker's: a retry gets the first result whatever has changed since (checked
      // before anything is validated again), and nobody else learns of it by guessing the key.
      const replay = async (operation: OperationRow) => {
        if (operation.payloadHash !== payloadHash || operation.createdByUserId !== actor.userId) {
          throw new IdempotencyConflictError();
        }
        return { operation: await withReceipt(operation), warnings: [] as string[] };
      };
      const first = await repo.findOperation({ idempotencyKey: request.idempotencyKey });
      if (first) return replay(first);

      const { context, compiled, warnings, mode } = await prepare(recipe, input);
      const at = now();
      const posted = mode === "post";
      const hasPostings = compiled.postings.length > 0;
      const operation: OperationRow = {
        id: newId("opr"),
        recipeId: recipe.recipeId,
        recipeVersion: recipe.version,
        idempotencyKey: request.idempotencyKey,
        status: posted ? "posted" : "draft",
        occurredOn: compiled.occurredOn,
        inputPayloadJson: JSON.stringify(input),
        payloadHash,
        ...snapshot(compiled),
        channel: actor.channel,
        createdByUserId: actor.userId,
        createdAt: at,
        postedByUserId: posted ? actor.userId : null,
        postedAt: posted ? at : null,
        voidedByUserId: null,
        voidedAt: null,
        voidReason: null,
        journalEntryId: posted && hasPostings ? newId("jrn") : null,
        reversalEntryId: null,
      };
      try {
        const receiptId = posted
          ? await commit(operation, compiled, context, false)
          : await repo.insertDraft(operation);
        return { operation: view(operation, receiptId ?? null), warnings };
      } catch (error) {
        // Two requests with the same key raced: the loser reports the winner's result.
        const winner = await repo.findOperation({ idempotencyKey: request.idempotencyKey });
        if (winner) return replay(winner);
        throw error;
      }
    },

    /** What submitting this input would record, and its warnings, without writing anything. */
    async preview(request: { recipeId: string; input: unknown }) {
      const recipe = findRecipe(request.recipeId);
      if (!recipe) throw new NotFoundError(`Unknown recipe "${request.recipeId}"`);
      const { compiled, warnings } = await prepare(recipe, parseInput(recipe, request.input));
      return { summary: compiled.summary, warnings };
    },

    /** Re-validates a draft against today's data and posts it. */
    async approveDraft(id: string) {
      requirePerson();
      const draft = await find(id);
      authorize(actor, "bk:draft:approve", organization);
      if (draft.status === "posted") return { operation: await withReceipt(draft), warnings: [] as string[] };
      const recipe = findRecipe(draft.recipeId);
      if (draft.status !== "draft") throw new ConflictError("Only drafts can be approved");
      if (recipe?.version !== draft.recipeVersion) throw new DraftOutdatedError();
      const { context, compiled, warnings, mode } = await prepare(
        recipe,
        parseInput(recipe, parseJson(draft.inputPayloadJson)),
      );
      // Approving is posting: the approver needs the right to post that kind of operation.
      if (mode !== "post") throw new ForbiddenError(`Role "${actor.role}" cannot approve ${recipe.recipeId}`);
      const operation: OperationRow = {
        ...draft,
        ...snapshot(compiled),
        status: "posted",
        postedByUserId: actor.userId,
        postedAt: now(),
        journalEntryId: compiled.postings.length > 0 ? newId("jrn") : null,
      };
      try {
        const receiptId = await commit(operation, compiled, context, true);
        return { operation: view(operation, receiptId), warnings };
      } catch (error) {
        // Approved or discarded by someone else meanwhile: answer as if that had come first.
        const latest = await find(id);
        if (latest.status === "posted") return { operation: await withReceipt(latest), warnings: [] as string[] };
        throw error;
      }
    },

    async discardDraft(id: string) {
      requirePerson();
      const draft = await find(id);
      authorize(actor, "bk:draft:discard", ownedBy(draft.createdByUserId));
      if (draft.status !== "draft" || !(await repo.deleteDraft(id))) {
        throw new ConflictError("Only drafts can be discarded");
      }
    },

    /** Posts the mirrored entry on the original date and voids what the operation created. */
    async voidOperation(id: string, reason: string) {
      requirePerson();
      const operation = await find(id);
      authorize(actor, "bk:operation:void", ownedBy(operation.createdByUserId));
      if (operation.status === "voided") return view(operation);
      if (operation.status !== "posted") {
        throw new ConflictError("A draft is discarded, not voided");
      }
      const profile = await deps.profile.getProfile();
      if (!can(actor, "bk:operation:void", organization)) {
        // Instructors may only take back their own outing of today, and only if no money moved.
        const settled = await repo.listAllocations({ settlementOperationId: id });
        if (operation.recipeId !== "outing" || operation.occurredOn !== today(profile) || settled.length > 0) {
          throw new ForbiddenError("Only today's own outings without payments can be voided");
        }
      }
      const postings = operation.journalEntryId
        ? await repo.listPostings({ journalEntryId: operation.journalEntryId })
        : [];
      const plan: VoidPlan = {
        operationId: id,
        voidedByUserId: actor.userId,
        voidedAt: now(),
        voidReason: reason,
        entry: operation.journalEntryId
          ? {
              id: newId("jrn"),
              fiscalYear: fiscalYearOf(operation.occurredOn, profile.fiscalYearStartMonth),
              entryDate: operation.occurredOn,
              narration: `reversal ${operation.recipeId}`,
              reversesEntryId: operation.journalEntryId,
            }
          : null,
        postings: postings.map((posting) => ({
          id: newId("pst"),
          accountId: posting.accountId,
          amountCents: -posting.amountCents,
          stepIndex: posting.stepIndex,
          partyId: posting.partyId,
          fiscalNature: posting.fiscalNature,
          boatId: posting.boatId,
          courseId: posting.courseId,
          externalRef: posting.externalRef,
        })),
      };
      await repo.voidOperation(plan).catch(rethrowLedgerError);
      return view(await find(id));
    },

    /**
     * Puts credit a member already has (an advance, a credit note) onto open charges.
     * Allocations only: no money moves, so no journal entry is written.
     */
    async applyCredit(request: {
      partyId: string;
      allocations: { openItemId: string; amountCents: MoneyCents }[];
      date?: string | undefined;
      idempotencyKey: string;
    }) {
      requirePerson();
      authorize(actor, "bk:member_ops:post", organization);
      const profile = await deps.profile.getProfile();
      const allocationDate = request.date ?? today(profile);
      await assertPeriodOpen(allocationDate);
      const partyIds = [request.partyId];
      const [accounts, postings, openItems, allocations] = await Promise.all([
        repo.listAccounts(),
        repo.listPostings({ partyId: request.partyId, activeOnly: true }),
        repo.listOpenItems({ partyIds, direction: "receivable", includeSettled: true }),
        repo.listAllocations({ partyId: request.partyId }),
      ]);
      // Ids derive from the key: a retry finds its own rows instead of applying the credit twice.
      const prefix = `alc_${(await sha256(request.idempotencyKey)).slice(0, 32)}_`;
      const applied = allocations.filter((allocation) => allocation.id.startsWith(prefix));
      if (applied.length > 0) {
        const perItem = (rows: { openItemId: string; amountCents: number }[]) => {
          const totals: Record<string, number> = {};
          for (const row of rows) totals[row.openItemId] = (totals[row.openItemId] ?? 0) + row.amountCents;
          return canonical(totals);
        };
        if (perItem(applied) !== perItem(request.allocations)) throw new IdempotencyConflictError();
        return { appliedCents: sum(applied.map((allocation) => allocation.amountCents)) };
      }
      const sources = creditSources({ accounts, postings, openItems, allocations });
      const rows: AllocationRow[] = [];
      for (const { openItemId, amountCents } of request.allocations) {
        const item = openItems.find((candidate) => candidate.id === openItemId);
        if (!item) throw new NotFoundError(`Open item ${openItemId} not found`);
        if (amountCents > item.originalAmountCents - item.allocatedCents) {
          throw new ValidationError(`Open item ${openItemId} has less than ${amountCents} cents open`);
        }
        let left = amountCents;
        for (const source of sources) {
          const take = Math.min(left, source.remainingCents);
          if (take <= 0) continue;
          rows.push({
            id: `${prefix}${rows.length}`,
            openItemId,
            settlementOperationId: source.operationId,
            settlementPostingId: source.postingId,
            allocationDate,
            kind: source.kind,
            amountCents: take,
          });
          source.remainingCents -= take;
          left -= take;
        }
        if (left > 0) throw new ValidationError("There is not enough unallocated credit");
      }
      await repo.applyAllocations(rows).catch(rethrowLedgerError);
      return { appliedCents: sum(rows.map((row) => row.amountCents)) };
    },

    /**
     * The dashboard's health strip. Cash and bank are as of today; what is owed adds up the directory's
     * lists, which it opens: whatever its date, and nobody's credit lowers what others owe.
     */
    async overview() {
      authorize(actor, "bk:open_items:read", organization);
      const profile = await deps.profile.getProfile();
      const [accounts, balances, partyBalances] = await Promise.all([
        repo.listAccounts(),
        repo.sumPostings({ to: today(profile) }),
        repo.sumPostingsByParty(),
      ]);
      const accountOf = new Map(accounts.map((account) => [account.id, account]));
      const liquid = (code: string) =>
        balances.find((row) => accountOf.get(row.accountId)?.code === code)?.sumCents ?? 0;
      const owed = (kind: "ar" | "ap") => {
        const parties = new Map<string, MoneyCents>();
        for (const { partyId, accountId, sumCents } of partyBalances) {
          if (accountOf.get(accountId)?.subledgerKind !== kind) continue;
          // Liabilities carry credit balances: what the organization owes reads positive.
          parties.set(partyId, (parties.get(partyId) ?? 0) + (kind === "ar" ? sumCents : -sumCents));
        }
        return sum([...parties.values()].filter((cents) => cents > 0));
      };
      return {
        cashCents: liquid(ACCOUNT.cash),
        bankCents: liquid(ACCOUNT.bank),
        receivablesCents: owed("ar"),
        payablesCents: owed("ap"),
      };
    },

    /** Officers and auditors see every operation; instructors the ones they recorded. */
    async listOperations(filter: OperationFilter) {
      const everything = can(actor, "bk:operation:read", organization);
      if (!everything) authorize(actor, "bk:operation:read", ownedBy(actor.userId));
      const rows = await repo.listOperations({ ...filter, ...(everything ? {} : { createdByUserId: actor.userId }) });
      return rows.map((row) => view(row));
    },

    async getOperation(id: string) {
      const operation = await find(id);
      authorize(actor, "bk:operation:read", ownedBy(operation.createdByUserId));
      return withReceipt(operation);
    },

    /** What a party still owes or is owed, item by item: what a payment form lets you tick. */
    async listOpenItems(filter: { partyId: string; direction?: "receivable" | "payable" | undefined }) {
      authorize(actor, "bk:open_items:read", organization);
      const [accounts, items] = await Promise.all([
        repo.listAccounts(),
        repo.listOpenItems({
          partyIds: [filter.partyId],
          ...(filter.direction ? { direction: filter.direction } : {}),
        }),
      ]);
      const codes = new Map(accounts.map((account) => [account.id, account.code]));
      return items.map((item) => ({
        id: item.id,
        direction: item.direction,
        itemDate: item.itemDate,
        description: item.description,
        originalAmountCents: item.originalAmountCents,
        openCents: item.originalAmountCents - item.allocatedCents,
        controlAccountCode: codes.get(item.controlAccountId) ?? "",
        invoiceStatus: item.invoiceStatus ?? "not_required",
        invoiceNumber: item.invoiceNumber ?? null,
        invoicedAt: item.invoicedAt ?? null,
      }));
    },

    /** Receivable open items waiting for an externally issued invoice number (`TODO fattura`). */
    async listPendingInvoices() {
      authorize(actor, "bk:open_items:read", organization);
      const [accounts, items] = await Promise.all([repo.listAccounts(), repo.listPendingInvoices()]);
      const codes = new Map(accounts.map((account) => [account.id, account.code]));
      const partyIds = [...new Set(items.map((item) => item.partyId))];
      const parties = new Map(
        (await Promise.all(partyIds.map((id) => directory.getPartyById(id)))).flatMap((p) => (p ? [[p.id, p]] : [])),
      );
      return items.map((item) => ({
        id: item.id,
        partyId: item.partyId,
        partyName: parties.get(item.partyId)?.displayName ?? item.partyId,
        itemDate: item.itemDate,
        dueDate: item.dueDate,
        description: item.description,
        originalAmountCents: item.originalAmountCents,
        openCents: item.originalAmountCents - item.allocatedCents,
        controlAccountCode: codes.get(item.controlAccountId) ?? "",
        sourceOperationId: item.sourceOperationId,
        invoiceStatus: item.invoiceStatus ?? "pending",
        invoiceNumber: item.invoiceNumber ?? null,
        invoicedAt: item.invoicedAt ?? null,
      }));
    },

    /** Records an externally issued invoice number on a receivable open item without touching posted entries. */
    async recordInvoiceNumber(request: { openItemId: string; invoiceNumber: string; invoicedAt?: number | undefined }) {
      requirePerson();
      authorize(actor, "bk:invoice:manage", organization);
      const invoiceNumber = request.invoiceNumber.trim();
      if (!invoiceNumber) throw new ValidationError("Invoice number is required");
      const invoicedAt = request.invoicedAt ?? now();
      const updated = await repo.setOpenItemInvoice(request.openItemId, { invoiceNumber, invoicedAt });
      if (!updated) throw new NotFoundError("Receivable open item not found");
      return { openItemId: request.openItemId, invoiceNumber, invoicedAt, invoiceStatus: "issued" as const };
    },

    /** Everything between the organization and a party; `month` (`YYYY-MM`, default this one) is the cap meter's. */
    async partyStatement(partyId: string, month?: string) {
      const party = await directory.getPartyById(partyId);
      if (!party) throw new NotFoundError("Party not found");
      authorize(actor, "bk:party_balances:read", ownedBy(party.userId));
      const [profile, accounts, postings, openItems, allocations] = await Promise.all([
        deps.profile.getProfile(),
        repo.listAccounts(),
        repo.listPostings({ partyId, activeOnly: true }),
        repo.listOpenItems({ partyIds: [partyId], includeSettled: true }),
        repo.listAllocations({ partyId }),
      ]);
      const statement = computePartyStatement({
        accounts,
        postings,
        openItems,
        allocations,
        month: month ?? today(profile).slice(0, 7),
        isInstructor: party.tags.includes("instructor"),
        monthlyCapCents: profile.instructorMonthlyCapCents,
      });
      const boatIds = [...statement.deposits, ...(statement.instructor?.groups ?? [])].flatMap(
        (row) => row.boatId ?? [],
      );
      const boats = await Promise.all([...new Set(boatIds)].map((id) => fleet.getBoat(id)));
      const boatName = (id: string | null) => boats.find((boat) => boat && boat.id === id)?.name ?? null;
      return {
        party: { id: party.id, kind: party.kind, displayName: party.displayName, tags: party.tags },
        ...statement,
        deposits: statement.deposits.map((row) => ({ ...row, boatName: boatName(row.boatId) })),
        instructor: statement.instructor && {
          ...statement.instructor,
          groups: statement.instructor.groups.map((group) => ({ ...group, boatName: boatName(group.boatId) })),
        },
      };
    },

    async getReceipt(id: string) {
      const receipt = await repo.findReceipt({ id });
      if (!receipt) throw new NotFoundError("Receipt not found");
      authorize(actor, "bk:operation:read", ownedBy((await find(receipt.operationId)).createdByUserId));
      const [profile, beneficiary] = await Promise.all([
        deps.profile.getProfile(),
        directory.getPartyById(receipt.beneficiaryPartyId),
      ]);
      if (!beneficiary) throw new NotFoundError("Party not found");
      return receiptDocument(profile, receipt, beneficiary);
    },

    /** The fiscal year's rendiconto, by cash, with its tie-out to the liquid accounts. */
    async rendiconto(year: number) {
      authorize(actor, "bk:books:read", organization);
      const { from, to, accounts, postings } = await fiscalYearLedger(year);
      const liquid = new Set(accounts.filter((account) => account.isLiquid).map((account) => account.id));
      const [allocations, opening, closing] = await Promise.all([
        repo.listAllocations({ from, to }),
        repo.sumPostings({ before: from }),
        repo.sumPostings({ to }),
      ]);
      return {
        year,
        from,
        to,
        ...computeCashBasisRendiconto({
          accounts,
          postings,
          allocations,
          openingLiquidCents: liquidCents(opening, liquid),
          closingLiquidCents: liquidCents(closing, liquid),
        }),
      };
    },

    async registroIvaMinori(year: number) {
      authorize(actor, "bk:books:read", organization);
      const profile = await deps.profile.getProfile();
      if (!hasTag(profile, "regime-398")) {
        throw new ValidationError("This organization is not under the L. 398/1991 regime");
      }
      const [accounts, postings] = await Promise.all([
        repo.listAccounts(),
        repo.listPostings({ from: `${year}-01-01`, to: `${year}-12-31`, activeOnly: true }),
      ]);
      return computeRegistroIvaMinori({
        accounts,
        postings,
        year,
        ceilingCents: profile.commercialCeilingCents,
      });
    },

    /** Result per boat and per course for a fiscal year. */
    async activityExtract(year: number) {
      authorize(actor, "bk:books:read", organization);
      const { accounts, postings } = await fiscalYearLedger(year);
      const extract = computeActivityExtract({ accounts, postings });
      const named = async <T extends { id: string }>(
        rows: T[],
        get: (id: string) => Promise<{ name: string } | null>,
      ) => Promise.all(rows.map(async (row) => ({ ...row, name: (await get(row.id))?.name ?? row.id })));
      return {
        year,
        boats: await named(extract.boats, fleet.getBoat),
        courses: await named(extract.courses, catalog.getCourse),
      };
    },

    /**
     * Locks a fiscal year: the ledger then refuses new entries and reversals dated inside it.
     * Only once the year is over, because nothing reopens it.
     */
    async closePeriod(year: number) {
      requirePerson();
      authorize(actor, "bk:period:close", organization);
      const profile = await deps.profile.getProfile();
      const bounds = fiscalYearBounds(year, profile.fiscalYearStartMonth);
      if (bounds.endsOn >= today(profile)) throw new ValidationError("A fiscal year is closed after it has ended");
      await repo.closePeriod({ fiscalYear: year, ...bounds, closedAt: now(), closedByUserId: actor.userId });
      return { fiscalYear: year, ...bounds, status: "closed" as const };
    },

    /** Every price, retired ones included: the forms pick theirs by tag and date. */
    async listPrices() {
      authorize(actor, "bk:prices:read", organization);
      const prices = await repo.listPrices();
      return prices.map(await priceViewer(prices));
    },

    /**
     * Adds a price, either cloned from an existing one (`from`, optionally retiring it with
     * `replace`) or created from scratch with its account and tags.
     */
    async createPrice(input: z.output<typeof priceInput>) {
      requirePerson();
      authorize(actor, "bk:prices:manage", organization);
      if (await repo.findPrice(input.code)) throw new ConflictError("Another price has that code");
      let source: PriceRow | undefined;
      if (input.from) {
        source = await repo.findPrice(input.from);
        if (!source) throw new NotFoundError("Price not found");
        if (input.replace && input.validFrom < source.validFrom) {
          throw new ValidationError("A price replaces another from a day it is in force on, or later");
        }
      }
      const defaultAccountCode = input.defaultAccountCode ?? source?.defaultAccountCode;
      if (!defaultAccountCode) throw new ValidationError("Choose an account or copy an existing price");
      const accounts = await repo.listAccounts();
      const byCode = new Map(accounts.filter((a) => a.active).map((a) => [a.code, a]));
      const mainAccount = byCode.get(defaultAccountCode);
      if (!mainAccount || (mainAccount.type !== "income" && mainAccount.type !== "expense")) {
        throw new ValidationError(`"${defaultAccountCode}" is not an active income or expense account`);
      }
      const payableAccountCode =
        input.payableAccountCode !== undefined ? input.payableAccountCode : (source?.payableAccountCode ?? null);
      if (payableAccountCode) {
        const payable = byCode.get(payableAccountCode);
        if (payable?.type !== "liability" || payable.subledgerKind !== "ap") {
          throw new ValidationError(`"${payableAccountCode}" is not an active payable account`);
        }
        if (mainAccount.type !== "expense") {
          throw new ValidationError("Only an expense price may specify a payable account");
        }
      }
      const commercialAccountCode =
        input.commercialAccountCode !== undefined
          ? input.commercialAccountCode
          : (source?.commercialAccountCode ?? null);
      if (commercialAccountCode) {
        const commercial = byCode.get(commercialAccountCode);
        if (commercial?.type !== "income") {
          throw new ValidationError(`"${commercialAccountCode}" is not an active income account`);
        }
        if (mainAccount.type !== "income") {
          throw new ValidationError("Only an income price may specify a commercial income account");
        }
      }
      const shares = input.shares ? await toShares(input.shares) : source ? sharesOf(source) : [];
      if (shares.length > 0 && (mainAccount.type === "expense" || payableAccountCode)) {
        throw new ValidationError("Expense prices cannot carry shares");
      }
      const resolvedTags = input.tags ?? (source ? parseJson<string[]>(source.tagsJson) : []);
      if (resolvedTags.length === 0) throw new ValidationError("A price must have at least one tag");
      const price: PriceRow = {
        id: newId("prc"),
        code: input.code,
        name: input.name,
        grossAmountCents: input.grossAmountCents,
        validFrom: input.validFrom,
        retiredOn: null,
        tagsJson: JSON.stringify(resolvedTags),
        conditionsJson: input.conditions ? JSON.stringify(input.conditions) : (source?.conditionsJson ?? "{}"),
        defaultAccountCode,
        payableAccountCode,
        commercialAccountCode,
        commercialVatRateBps:
          input.commercialVatRateBps !== undefined
            ? input.commercialVatRateBps
            : source
              ? source.commercialVatRateBps
              : commercialAccountCode
                ? 2200
                : 0,
        splitsJson: buildSplits(input.grossAmountCents, shares),
      };
      await repo.insertPrice(price, input.replace && source ? source.code : undefined);
      return (await priceViewer([price]))(price);
    },

    /** Edits a price's name, amount, shares, dates, tags, or conditions. */
    async updatePrice(code: string, patch: z.output<typeof pricePatch>) {
      requirePerson();
      authorize(actor, "bk:prices:manage", organization);
      const price = await repo.findPrice(code);
      if (!price) throw new NotFoundError("Price not found");
      const nextValidFrom = patch.validFrom ?? price.validFrom;
      const nextRetiredOn = patch.retiredOn === undefined ? price.retiredOn : patch.retiredOn;
      if (nextRetiredOn && nextRetiredOn < nextValidFrom) {
        throw new ValidationError("A price is retired on the day it starts or later");
      }
      const nextGross = patch.grossAmountCents ?? price.grossAmountCents;
      let splitsJson = price.splitsJson;
      if (patch.shares !== undefined || patch.grossAmountCents !== undefined) {
        const nextShares = patch.shares ? await toShares(patch.shares) : sharesOf(price);
        if (nextShares.length > 0) {
          const account = (await repo.listAccounts()).find((a) => a.code === price.defaultAccountCode);
          if (account?.type === "expense" || price.payableAccountCode) {
            throw new ValidationError("Expense prices cannot carry shares");
          }
        }
        splitsJson = buildSplits(nextGross, nextShares);
      }
      const changes = {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.grossAmountCents !== undefined ? { grossAmountCents: patch.grossAmountCents } : {}),
        ...(patch.validFrom !== undefined ? { validFrom: patch.validFrom } : {}),
        ...(patch.tags !== undefined ? { tagsJson: JSON.stringify(patch.tags) } : {}),
        ...(patch.conditions !== undefined ? { conditionsJson: JSON.stringify(patch.conditions) } : {}),
        ...(patch.retiredOn !== undefined ? { retiredOn: patch.retiredOn } : {}),
        ...(patch.shares !== undefined || patch.grossAmountCents !== undefined ? { splitsJson } : {}),
      };
      await repo.updatePrice(code, changes);
      const saved = { ...price, ...changes };
      return (await priceViewer([saved]))(saved);
    },

    /** Deletes a price. Past operations keep their own price snapshot. */
    async deletePrice(code: string) {
      requirePerson();
      authorize(actor, "bk:prices:manage", organization);
      if (!(await repo.deletePrice(code))) throw new NotFoundError("Price not found");
    },
  };
}

export type BookkeepingService = ReturnType<typeof createBookkeepingService>;
