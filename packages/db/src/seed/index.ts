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
import { defaultConsentPurposes, itAsdAccounts, itAsdCardTypes, itAsdFederations, itAsdPrices2026 } from "./it-asd.ts";
import { sailingPrices2026, sampleBoats } from "./sailing.ts";

/** The activities an organization has; its jurisdiction is the Italian ASD, the only one there is. */
type SeedModules = { activities: readonly string[] };

/**
 * Seeds an organization with the Italian ASD books and what its activity modules bring, in one
 * atomic, idempotent `db.batch`. Safe to run at organization creation and again on every `pnpm db:seed`.
 */
export async function seedOrganization(
  db: Db,
  organizationId: string,
  modules: SeedModules = { activities: ["sailing", "courses"] },
) {
  const has = (activity: string) => modules.activities.includes(activity);
  const prices = [
    ...itAsdPrices2026,
    ...(has("courses") ? coursePrices2026 : []),
    ...(has("sailing") ? sailingPrices2026 : []),
  ];

  // One row per statement: D1 caps a statement at 100 bound parameters.
  const [first, ...rest] = [
    ...itAsdAccounts.map((row) =>
      db
        .insert(bkAccounts)
        .values({ ...row, organizationId })
        .onConflictDoNothing(),
    ),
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
    ...itAsdFederations.map((row) =>
      db
        .insert(dirParties)
        .values({ ...row, organizationId, kind: "organization", tagsJson: '["federation"]' })
        .onConflictDoNothing(),
    ),
    ...itAsdCardTypes.map((row) =>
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
    ...(has("sailing") ? sampleBoats : []).map((row) =>
      db
        .insert(fltBoats)
        .values({ ...row, organizationId })
        .onConflictDoNothing(),
    ),
    ...(has("courses") ? sampleCourseTemplates : []).map(({ variants, pricingTiers, ...row }) =>
      db
        .insert(crsCourseTemplates)
        .values({
          ...row,
          variantsJson: JSON.stringify(variants),
          pricingTiersJson: JSON.stringify(pricingTiers),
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
