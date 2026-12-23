import type { PaymentMethod } from "../bookkeeping/types.ts";

// Orthogonal module axes: an organization picks one jurisdiction (legal/fiscal rules and document
// representation) and composes zero or more activity modules (sports, resources, workflows).
// The database stays standardized; modules govern defaults, rules, active recipes and capabilities.

export type JurisdictionId = "it-asd";
export type ActivityId = "sailing" | "courses";
/** UI/API feature areas an activity module turns on (a rowing module can also turn on `fleet`). */
export type Capability = "fleet" | "courses";

/** Which module owns a recipe (or `"core"` when every organization gets it). */
export type RecipeModule = "core" | `jurisdiction:${JurisdictionId}` | `activity:${ActivityId}`;

/** Legal wording and method labels printed on receipts. */
export interface ReceiptTemplate {
  fiscalLegend: string;
  bolloLegend: string | null;
  advanceLine: string;
  paymentPrefix: string;
  traceableLabel: string;
  nonTraceableLabel: string;
  methodLabels: Record<PaymentMethod, string>;
}

/** One country/legal regime per organization. */
export interface JurisdictionModule {
  id: JurisdictionId;
  currency: string;
  timeZone: string;
  fiscalYearStartMonth: number;
  tags: readonly string[];
  /** Legal ceiling for a single cash payment (`null` = no statutory cash limit). */
  cashLimitCents: number | null;
  /** Monthly collaborator reimbursement threshold (`null` = no cap warning). */
  collaboratorMonthlyCapCents: number | null;
  /** Annual commercial revenue ceiling, e.g. L. 398/1991 (`null` = no ceiling). */
  commercialCeilingCents: number | null;
  receipt: ReceiptTemplate;
}

/** An activity/sport vertical. Organizations can combine several (e.g. sailing + courses). */
export interface ActivityModule {
  id: ActivityId;
  capabilities: readonly Capability[];
  /** Default sport label on receipts when this activity is enabled and the org sets no override. */
  defaultSportLabel?: string;
}

/** Persisted per organization in `organization.metadata.modules`. */
export interface OrgModules {
  jurisdiction: JurisdictionId;
  activities: ActivityId[];
}

export interface ResolvedModules {
  config: OrgModules;
  jurisdiction: JurisdictionModule;
  activities: ActivityModule[];
  capabilities: Capability[];
  defaultSport: string;
}
