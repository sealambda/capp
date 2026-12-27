import { describe, expect, test, vi } from "vitest";
import { toBeancount } from "../bookkeeping/exports/beancount.ts";
import { accounts } from "../bookkeeping/fixtures.ts";
import type { BookkeepingRepo, CoursesPort, FleetPort, PartyDirectoryPort } from "../bookkeeping/ports.ts";
import { createBookkeepingService, parseOrgProfile } from "../bookkeeping/service.ts";
import { computePartyStatement, computeRegistroIvaMinori } from "../bookkeeping/statements.ts";
import { isRecipeModuleEnabled, resolveModules } from "./index.ts";

const stubParty = {
  id: "pty_1",
  userId: null,
  kind: "person" as const,
  displayName: "Ada",
  taxCode: null,
  birthYear: null,
  tags: [] as string[],
};

function stubDeps() {
  const repo = {
    listAccounts: async () => accounts,
    listPrices: async () => [],
    listOpenItems: async () => [],
    listPeriods: async () => [],
    findOperation: async () => undefined,
    sumPostings: async () => [],
    findPrice: async () => undefined,
    getUserPreferences: async () => null,
  } as unknown as BookkeepingRepo;
  const directory = {
    getPartyById: async () => stubParty,
    getPartyByUserId: async () => null,
    getPartyByCode: async () => null,
    getPartyFiscalContext: async () => ({
      party: stubParty,
      isActiveMember: true,
      isInstructor: false,
      pricingRole: "member" as const,
    }),
    searchParties: async () => [],
    hasMembership: async () => false,
  } as unknown as PartyDirectoryPort;
  const fleet = { getBoat: async () => null, listBoats: async () => [] } as unknown as FleetPort;
  const courses = {
    getCourse: async () => null,
    listCourses: async () => [],
    listEnrollments: async () => [],
    outingsLeft: async () => ({}),
  } as unknown as CoursesPort;
  const cardTypes = { listCardTypes: async () => [] };
  return { repo, directory, fleet, courses, cardTypes };
}

describe("modules", () => {
  test("defaults to the Italian ASD + sailing + courses preset", () => {
    const profile = parseOrgProfile({ name: "Club", metadata: null });
    expect(profile.modules).toEqual({ jurisdiction: "it-asd", activities: ["sailing", "courses"] });
    expect(profile.currency).toBe("EUR");
    expect(profile.timeZone).toBe("Europe/Rome");
    expect(profile.cashLimitCents).toBe(99_999);
    expect(profile.instructorMonthlyCapCents).toBe(40_000);
    expect(profile.commercialCeilingCents).toBe(40_000_000);
    expect(profile.sport).toBe("Vela");
    expect(resolveModules(profile.modules).capabilities).toEqual(["fleet", "courses"]);
  });

  test("composes orthogonal activity modules and deduplicates capabilities", () => {
    const resolved = resolveModules({ jurisdiction: "it-asd", activities: ["sailing", "sailing", "courses"] });
    expect(resolved.config.activities).toEqual(["sailing", "courses"]);
    expect(resolved.capabilities).toEqual(["fleet", "courses"]);

    const sailingOnly = resolveModules({ jurisdiction: "it-asd", activities: ["sailing"] });
    expect(sailingOnly.capabilities).toEqual(["fleet"]);
    expect(isRecipeModuleEnabled(sailingOnly.config, "activity:sailing")).toBe(true);
    expect(isRecipeModuleEnabled(sailingOnly.config, "activity:courses")).toBe(false);
    expect(isRecipeModuleEnabled(sailingOnly.config, "jurisdiction:it-asd")).toBe(true);
    expect(isRecipeModuleEnabled(sailingOnly.config, "core")).toBe(true);

    expect(resolveModules({ activities: [] }).capabilities).toEqual([]);
  });

  test("warns instead of silently swallowing invalid organization metadata", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const profile = parseOrgProfile({ name: "Club", metadata: "{not json" });
      expect(profile.legalName).toBe("Club");
      expect(profile.modules).toEqual({ jurisdiction: "it-asd", activities: ["sailing", "courses"] });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  test("an organization's own settings override what its modules default to", () => {
    const profile = parseOrgProfile({
      name: "Club",
      metadata: JSON.stringify({
        bookkeeping: { sport: "Canottaggio", currency: "CHF", timeZone: "Europe/Zurich", cashLimitCents: null },
      }),
    });
    expect(profile).toMatchObject({
      sport: "Canottaggio",
      currency: "CHF",
      timeZone: "Europe/Zurich",
      cashLimitCents: null,
      instructorMonthlyCapCents: 40_000,
    });
  });

  test("statements show no cap or ceiling to an organization that has none", () => {
    const statement = computePartyStatement({
      accounts,
      postings: [],
      openItems: [],
      allocations: [],
      month: "2026-06",
      isInstructor: true,
      monthlyCapCents: null,
    });
    expect(statement.instructor?.monthlyCapCents).toBeNull();
    expect(statement.instructor?.capExceeded).toBe(false);

    const vat = computeRegistroIvaMinori({
      accounts,
      postings: [],
      year: 2026,
      ceilingCents: null,
    });
    expect(vat.ceilingCents).toBeNull();
    expect(vat.ceilingExceeded).toBe(false);
  });

  test("beancount uses the configured currency", () => {
    const bc = toBeancount({
      title: "Test",
      currency: "GBP",
      from: "2026-01-01",
      to: "2026-12-31",
      accounts,
      opening: [{ accountId: "acc_1000", sumCents: 1000 }],
      entries: [],
    });
    expect(bc).toContain('option "operating_currency" "GBP"');
    expect(bc).toContain("2026-01-01 open Assets:Liquidita:Cassa GBP");
    expect(bc).toContain("2027-01-01 balance Assets:Liquidita:Cassa  10.00 GBP");
  });

  test("the service offers and records only the recipes of the organization's modules", async () => {
    const deps = stubDeps();
    const profile = parseOrgProfile({
      name: "No Activities",
      metadata: JSON.stringify({ modules: { activities: [] } }),
    });
    const service = createBookkeepingService({
      actor: { userId: "usr_1", organizationId: "org_1", role: "owner", scopes: ["*"], channel: "ui" },
      ...deps,
      profile: { getProfile: async () => profile },
      newId: (prefix) => `${prefix}_1`,
    });
    const { recipes } = await service.listRecipes();
    expect(recipes.some((r) => r.recipeId === "outing")).toBe(false);
    expect(recipes.some((r) => r.recipeId === "course_enrollment")).toBe(false);
    expect(recipes.some((r) => r.recipeId === "membership")).toBe(true);
    expect(recipes.some((r) => r.recipeId === "member_payment")).toBe(true);

    await expect(
      service.submit({
        recipeId: "course_enrollment",
        input: { member: "pty_1", course: "crs_1", date: "2026-06-01" },
        idempotencyKey: "key_disabled_1",
      }),
    ).rejects.toThrow(/not enabled/i);
  });

  test("an agent cannot change prices, even for an owner", async () => {
    const deps = stubDeps();
    const profile = parseOrgProfile({ name: "Club", metadata: null });
    const agentService = createBookkeepingService({
      actor: { userId: "usr_1", organizationId: "org_1", role: "owner", scopes: ["*"], channel: "mcp_agent" },
      ...deps,
      profile: { getProfile: async () => profile },
      newId: (prefix) => `${prefix}_1`,
    });
    await expect(agentService.updatePrice("ANY", { name: "Nope" })).rejects.toThrow(/agent/i);
  });
});
