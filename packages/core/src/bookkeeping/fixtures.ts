import { chartOfAccounts, prices2026, sailingCardTypes } from "@capp/db";
import type { PartyFiscalContext } from "./ports.ts";
import { type CompileContext, compileOperation } from "./recipes/compiler.ts";
import { findRecipe } from "./recipes/registry.ts";
import { buildInputSchema } from "./recipes/schema.ts";
import { parseOrgProfile } from "./service.ts";
import type { Account, AllocationView, OpenItemView, PostingView, PriceRow } from "./types.ts";

// Test fixtures: the real seed (chart of accounts, 2026 prices) and a ledger kept in arrays,
// so recipes, statements and reports can be tested together without a database.

export const accounts: Account[] = chartOfAccounts.map((row) => ({
  id: `acc_${row.code}`,
  code: row.code,
  name: row.name,
  type: row.type,
  subledgerKind: row.subledgerKind ?? "none",
  defaultFiscalNature: row.defaultFiscalNature ?? "none",
  reportGroup: row.reportGroup,
  isLiquid: row.isLiquid ?? false,
  active: true,
  parentCode: row.parentCode ?? null,
  beancountName: row.beancountName ?? null,
}));

const prices: PriceRow[] = prices2026.map((price, index) => ({
  id: `prc_${index}`,
  code: price.code,
  name: price.name,
  grossAmountCents: price.grossAmountCents,
  validFrom: "2026-01-01",
  retiredOn: null,
  tagsJson: JSON.stringify(price.tags),
  conditionsJson: JSON.stringify(price.conditions ?? {}),
  defaultAccountCode: price.defaultAccountCode,
  payableAccountCode: price.payableAccountCode ?? null,
  commercialAccountCode: price.commercialAccountCode ?? null,
  commercialVatRateBps: price.commercialVatRateBps ?? 2200,
  splitsJson: price.splits ? JSON.stringify(price.splits) : null,
}));

const party = (
  id: string,
  displayName: string,
  pricingRole: PartyFiscalContext["pricingRole"],
  tags: string[] = [],
  kind: "person" | "organization" = "person",
  code: string | null = null,
): PartyFiscalContext => ({
  party: { id, userId: null, code, kind, displayName, taxCode: null, birthYear: null, tags },
  isActiveMember: pricingRole !== "non_member",
  isInstructor: pricingRole === "instructor",
  pricingRole,
});

/** Anna and Bruno are members, Carla is not, Ivo is an instructor. */
const parties = [
  party("pty_anna", "Anna Verdi", "member"),
  party("pty_bruno", "Bruno Neri", "member"),
  party("pty_carla", "Carla Blu", "non_member"),
  party("pty_ivo", "Ivo Istruttore", "instructor", ["instructor"]),
  party("pty_cantiere", "Cantiere Nautico", "non_member", ["supplier"], "organization"),
  party("pty_uisp", "UISP", "non_member", ["federation"], "organization", "UISP"),
  party("pty_fiv", "FIV", "non_member", ["federation"], "organization", "FIV"),
];

/** The seeded cards, and GOLD, which the club no longer sells. */
const cardTypes = [
  ...sailingCardTypes.map((card) => ({ ...card, requestable: true, active: true })),
  ...sailingCardTypes
    .slice(0, 1)
    .map((card) => ({ ...card, code: "GOLD", name: "Gold", requestable: true, active: false })),
];

export const profile = { ...parseOrgProfile({ name: "ASD Vela Test", metadata: null }), taxCode: "90000000000" };

export const codeOf = (accountId: string) => accounts.find((account) => account.id === accountId)?.code ?? accountId;
/** `[account code, signed cents]` per posting: debits positive, credits negative. */
export const legs = (postings: { accountId: string; amountCents: number }[]) =>
  postings.map((posting) => [codeOf(posting.accountId), posting.amountCents]);

/** A ledger in memory: `post` compiles a recipe against it and records what it produced. */
export function createLedger() {
  const postings: PostingView[] = [];
  const openItems: OpenItemView[] = [];
  const allocations: AllocationView[] = [];
  let ids = 0;
  let operations = 0;
  const context = (): CompileContext => ({
    profile,
    accounts,
    prices,
    parties,
    partyIdsByCode: { UISP: "pty_uisp", FIV: "pty_fiv" },
    boats: [
      { id: "bot_1", code: "B1", name: "Barca 1" },
      { id: "bot_4", code: "B4", name: "Barca 4" },
    ],
    courses: [
      {
        id: "crs_patente",
        code: "PATENTE",
        name: "Patente nautica",
        kind: "course",
        beneficiaryPartyId: null,
        startDate: "2026-10-01",
        templateId: null,
        defaultPriceCode: "PAT-2026-PRIMA",
        defaultPriceCents: null,
        defaultAccountCode: "4020",
        variants: [
          { code: "entro", name: "Seconda metà, entro 12 miglia", priceCode: "PAT-2026-ENTRO" },
          { code: "oltre", name: "Seconda metà, oltre 12 miglia", priceCode: "PAT-2026-OLTRE" },
        ],
        includedOutings: 5,
        outingGrants: [
          { bucket: "nytec", count: 4, faceValueCents: 5000 },
          { bucket: "clochard", count: 1, faceValueCents: 7500 },
        ],
      },
      {
        id: "crs_base",
        code: "VELA-BASE",
        name: "Corso vela base",
        kind: "course",
        beneficiaryPartyId: null,
        startDate: "2026-05-09",
        templateId: null,
        defaultPriceCode: "VELA-BASE-2026",
        defaultPriceCents: null,
        defaultAccountCode: "4030",
        variants: [],
        includedOutings: 0,
        outingGrants: [],
      },
    ],
    cardTypes,
    openItems: openItems.filter((item) => item.allocatedCents < item.originalAmountCents),
    newId: (prefix) => `${prefix}_${++ids}`,
  });

  return {
    accounts,
    postings,
    openItems,
    allocations,
    context,
    /** The open items of a party, oldest first. */
    itemsOf: (partyId: string) => openItems.filter((item) => item.partyId === partyId),
    post(recipeId: string, input: Record<string, unknown>) {
      const recipe = findRecipe(recipeId);
      if (!recipe) throw new Error(`Unknown recipe ${recipeId}`);
      const compiled = compileOperation(recipe, buildInputSchema(recipe).parse(input), context());
      const operationId = `opr_${++operations}`;
      const journalEntryId = `jrn_${operations}`;
      postings.push(
        ...compiled.postings.map(({ externalRef: _, ...posting }) => ({
          ...posting,
          journalEntryId,
          operationId,
          entryDate: compiled.occurredOn,
        })),
      );
      openItems.push(
        ...compiled.openItems.map((item) => ({
          ...item,
          sourceOperationId: operationId,
          status: "open" as const,
          allocatedCents: 0,
        })),
      );
      for (const allocation of compiled.allocations) {
        const item = openItems.find((candidate) => candidate.id === allocation.openItemId);
        if (!item) throw new Error(`Unknown open item ${allocation.openItemId}`);
        item.allocatedCents += allocation.amountCents;
        allocations.push({
          ...allocation,
          settlementOperationId: operationId,
          direction: item.direction,
          partyId: item.partyId,
          controlAccountId: item.controlAccountId,
          categorySplitsJson: item.categorySplitsJson,
        });
      }
      return compiled;
    },
  };
}
