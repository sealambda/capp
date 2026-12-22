import { z } from "zod";
import { COURSES_MODULE } from "./activities/courses.ts";
import { SAILING_MODULE } from "./activities/sailing.ts";
import { IT_ASD_MODULE } from "./jurisdictions/it-asd.ts";
import type {
  ActivityId,
  ActivityModule,
  Capability,
  JurisdictionId,
  JurisdictionModule,
  OrgModules,
  RecipeModule,
  ResolvedModules,
} from "./types.ts";

const JURISDICTION_MODULES: Record<JurisdictionId, JurisdictionModule> = {
  "it-asd": IT_ASD_MODULE,
};

const ACTIVITY_MODULES: Record<ActivityId, ActivityModule> = {
  sailing: SAILING_MODULE,
  courses: COURSES_MODULE,
};

export const JURISDICTION_IDS = Object.keys(JURISDICTION_MODULES) as [JurisdictionId, ...JurisdictionId[]];
export const ACTIVITY_IDS = Object.keys(ACTIVITY_MODULES) as [ActivityId, ...ActivityId[]];

/** Default for existing organizations (Italian sailing club preset). */
const DEFAULT_ORG_MODULES: OrgModules = {
  jurisdiction: "it-asd",
  activities: ["sailing", "courses"],
};

export const orgModulesSchema = z.object({
  jurisdiction: z.enum(JURISDICTION_IDS).default(DEFAULT_ORG_MODULES.jurisdiction),
  activities: z
    .array(z.enum(ACTIVITY_IDS))
    .default([...DEFAULT_ORG_MODULES.activities])
    .transform((list) => [...new Set(list)]),
});

/** Resolves one jurisdiction + zero or more orthogonal activity modules into capabilities & defaults. */
export function resolveModules(input?: Partial<OrgModules>): ResolvedModules {
  const config: OrgModules = {
    jurisdiction: input?.jurisdiction ?? DEFAULT_ORG_MODULES.jurisdiction,
    activities: [...new Set(input?.activities ?? DEFAULT_ORG_MODULES.activities)],
  };
  const jurisdiction = JURISDICTION_MODULES[config.jurisdiction];
  const activities = config.activities.map((id) => ACTIVITY_MODULES[id]);
  const capabilities = [...new Set(activities.flatMap((activity) => activity.capabilities))] as Capability[];
  const defaultSport = activities.find((activity) => activity.defaultSportLabel)?.defaultSportLabel ?? "";
  return { config, jurisdiction, activities, capabilities, defaultSport };
}

/** Whether a recipe owned by `owner` is active for an organization with `modules`. */
export function isRecipeModuleEnabled(modules: OrgModules, owner: RecipeModule = "core"): boolean {
  if (owner === "core") return true;
  if (owner.startsWith("jurisdiction:")) return owner.slice("jurisdiction:".length) === modules.jurisdiction;
  if (owner.startsWith("activity:")) {
    return modules.activities.includes(owner.slice("activity:".length) as ActivityId);
  }
  return false;
}
