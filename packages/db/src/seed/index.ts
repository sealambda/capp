import type { Db } from "../index.ts";
import {
  bkAccounts,
  bkPrices,
  crmConsentPurposes,
  crsCourses,
  crsCourseTemplates,
  dirParties,
  fltBoats,
  memCardTypes,
} from "../schema.ts";
import { coursePrices2026, sampleCourses, sampleCourseTemplates } from "./courses.ts";
import {
  defaultConsentPurposes,
  itAsdAccounts,
  itAsdBaseCardTypes,
  itSailingCardPrices2026,
  itSailingCardTypes,
  itSailingFederations,
} from "./it-asd.ts";
import { sailingPrices2026, sampleBoats } from "./sailing.ts";

/** The activities an organization has; its jurisdiction is the Italian ASD, the only one there is. */
type SeedModules = { activities: readonly string[] };

/**
 * Mandatory jurisdiction baseline for every new organization: chart of accounts, a single generic
 * base membership card type, and sport-agnostic consent purposes. Never seeds club-specific
 * federations, prices, boats, or course catalogs.
 */
export async function seedOrganization(db: Db, organizationId: string) {
  // One row per statement: D1 caps a statement at 100 bound parameters.
  const [first, ...rest] = [
    ...itAsdAccounts.map((row) =>
      db
        .insert(bkAccounts)
        .values({ ...row, organizationId })
        .onConflictDoNothing(),
    ),
    ...itAsdBaseCardTypes.map((row) =>
      db
        .insert(memCardTypes)
        .values({ ...row, organizationId })
        .onConflictDoNothing(),
    ),
    ...defaultConsentPurposes.map((row) =>
      db
        .insert(crmConsentPurposes)
        .values({ ...row, id: `cpr_${organizationId}_${row.code}`, organizationId })
        .onConflictDoNothing(),
    ),
  ];
  if (first) await db.batch([first, ...rest]);
}

/**
 * Optional Italian sailing school starter pack: UISP/FIV federations and card rules, 2026 prices,
 * sample fleet, and sample course templates/editions. Idempotent; used by demo/test seeds and
 * opt-in org onboarding (`metadata.starterPack === "it-sailing"`).
 */
export async function seedSailingStarterPack(
  db: Db,
  organizationId: string,
  modules: SeedModules = { activities: ["sailing", "courses"] },
) {
  const has = (activity: string) => modules.activities.includes(activity);
  const prices = [
    ...itSailingCardPrices2026,
    ...(has("courses") ? coursePrices2026 : []),
    ...(has("sailing") ? sailingPrices2026 : []),
  ];

  const [first, ...rest] = [
    ...prices.map(({ tags, conditions = {}, splits, ...price }) =>
      db
        .insert(bkPrices)
        .values({
          ...price,
          commercialVatRateBps: price.commercialVatRateBps ?? 2200,
          organizationId,
          validFrom: "2026-01-01",
          tagsJson: JSON.stringify(tags),
          conditionsJson: JSON.stringify(conditions),
          splitsJson: splits ? JSON.stringify(splits) : null,
        })
        .onConflictDoNothing(),
    ),
    ...itSailingFederations.map((row) =>
      db
        .insert(dirParties)
        .values({ ...row, organizationId, kind: "organization", tagsJson: '["federation"]' })
        .onConflictDoNothing(),
    ),
    ...itSailingCardTypes.map((row) =>
      db
        .insert(memCardTypes)
        .values({ ...row, organizationId })
        .onConflictDoUpdate({
          target: [memCardTypes.organizationId, memCardTypes.code],
          set: {
            name: row.name,
            description: row.description,
            isBase: row.isBase,
            requiresMedicalCert: row.requiresMedicalCert,
            requestable: "requestable" in row ? row.requestable : true,
            federationPartyCode: row.federationPartyCode,
            periodEndMonth: row.periodEndMonth,
            periodEndDay: row.periodEndDay,
            graceDays: row.graceDays,
            sortOrder: row.sortOrder,
          },
        }),
    ),
    ...(has("sailing") ? sampleBoats : []).map((row) =>
      db
        .insert(fltBoats)
        .values({ ...row, organizationId })
        .onConflictDoNothing(),
    ),
    ...(has("courses") ? sampleCourseTemplates : []).map(({ variants, outingGrants, ...row }) =>
      db
        .insert(crsCourseTemplates)
        .values({
          ...row,
          variantsJson: JSON.stringify(variants),
          outingGrantsJson: JSON.stringify(outingGrants),
          id: `ctp_${organizationId}_${row.code}`,
          organizationId,
        })
        .onConflictDoNothing(),
    ),
    ...(has("courses") ? sampleCourses : []).map(({ templateCode, ...row }) =>
      db
        .insert(crsCourses)
        .values({ ...row, templateId: `ctp_${organizationId}_${templateCode}`, organizationId })
        .onConflictDoNothing(),
    ),
  ];
  if (first) await db.batch([first, ...rest]);
}
