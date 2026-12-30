import { ForbiddenError } from "./errors.ts";

/** Ordered from most to least privileged. `auditor` is read-only; `member` is portal-only. */
export const ROLES = ["owner", "admin", "instructor", "auditor", "member"] as const;
export type Role = (typeof ROLES)[number];

/** How a request reached the application. An AI agent (`mcp_agent`) may only ever save drafts. */
const CHANNELS = ["ui", "cli", "mcp_agent", "api"] as const;
export type Channel = (typeof CHANNELS)[number];

/** Who is calling, before any organization is resolved. Session today; API key / MCP OAuth later. */
export interface Identity {
  userId: string;
  /** `"*"` for interactive sessions; a list of actions for scoped credentials (API keys, MCP). */
  scopes: readonly string[];
  channel: Channel;
}

/** An identity acting inside one organization. Every domain service takes one. */
export interface Actor extends Identity {
  organizationId: string;
  role: Role;
}

const STAFF = ["owner", "admin", "instructor"] as const;
const OFFICERS = ["owner", "admin"] as const;
const STAFF_AND_AUDITOR = ["owner", "admin", "instructor", "auditor"] as const;

/**
 * `any`: roles allowed on every resource. `own`: roles allowed only on resources they created or own.
 * In bookkeeping the owner is the treasurer, the admin the secretary, instructors run outings and
 * save drafts, auditors are read-only, and members only access their own portal.
 */
const POLICY = {
  "member:invite": { any: OFFICERS, own: [] },
  "organization:update": { any: OFFICERS, own: [] },
  "organization:delete": { any: ["owner"], own: [] },
  "directory:read": { any: STAFF_AND_AUDITOR, own: [] },
  "directory:party:create": { any: STAFF, own: [] },
  // Editing a party's details and tags, archiving it.
  "directory:party:manage": { any: OFFICERS, own: [] },
  // The club's whole list at once: people, documents, cards already held, certificate dates.
  "directory:import": { any: OFFICERS, own: [] },
  // Inviting a party to the dashboard, linking a login, changing its role, revoking it. Admins stop
  // at instructor, auditor, and member: the service enforces that ceiling and keeps the last owner.
  "directory:staff_access:manage": { any: OFFICERS, own: [] },
  // The address book with every party's balances, as a spreadsheet.
  "directory:export": { any: ["owner", "admin", "auditor"], own: [] },
  // CRM: configurable consent purposes, saved audience segments, and marketing exports.
  "crm:read": { any: ["owner", "admin", "auditor"], own: [] },
  "crm:manage": { any: OFFICERS, own: [] },
  "crm:export": { any: ["owner", "admin", "auditor"], own: [] },
  "fleet:read": { any: STAFF_AND_AUDITOR, own: [] },
  "fleet:manage": { any: OFFICERS, own: [] },
  "courses:read": { any: STAFF_AND_AUDITOR, own: [] },
  "courses:manage": { any: OFFICERS, own: [] },
  // An outing is "owned" by its instructor: instructors post (and void) their own only.
  "bk:outing:post": { any: OFFICERS, own: ["instructor"] },
  "bk:member_ops:post": { any: OFFICERS, own: [] },
  "bk:member_ops:draft": { any: STAFF, own: [] },
  "bk:treasury_ops:post": { any: ["owner"], own: [] },
  "bk:treasury_ops:draft": { any: OFFICERS, own: [] },
  "bk:price:override": { any: OFFICERS, own: [] },
  // Approving also needs the `:post` right of the draft's recipe category.
  "bk:draft:approve": { any: OFFICERS, own: [] },
  "bk:draft:discard": { any: OFFICERS, own: ["instructor"] },
  "bk:operation:read": { any: ["owner", "admin", "auditor"], own: ["instructor"] },
  "bk:operation:void": { any: ["owner"], own: ["instructor"] },
  "bk:open_items:read": { any: ["owner", "admin", "auditor"], own: [] },
  "bk:invoice:manage": { any: OFFICERS, own: [] },
  "bk:period:close": { any: ["owner"], own: [] },
  // Prices: staff & auditors see them (the forms offer them); owners and admins add, edit or delete them.
  "bk:prices:read": { any: STAFF_AND_AUDITOR, own: [] },
  "bk:prices:manage": { any: OFFICERS, own: [] },
  // The books workbench, the fiscal reports and the accountant's exports.
  "bk:books:read": { any: ["owner", "auditor"], own: [] },
  "bk:reconcile": { any: ["owner"], own: [] },
  // What a party owes and is owed. A party is "owned" by the login linked to it.
  "bk:party_balances:read": { any: ["owner", "admin", "auditor"], own: ["instructor"] },
  // Personal area: every role opens their own linked party, and the people shared with them.
  "portal:read": { any: [], own: ROLES },
  "portal:profile:update": { any: OFFICERS, own: ROLES },
  "portal:membership:renew": { any: [], own: ROLES },
  // Medical certificates (GDPR Art. 9): strictly officers, the member themselves and who acts for them.
  "medical_cert:read": { any: OFFICERS, own: ROLES },
  "medical_cert:record": { any: OFFICERS, own: ROLES },
  "medical_cert:review": { any: OFFICERS, own: [] },
  // Membership cards, federation issuance, and request review.
  "membership:manage": { any: OFFICERS, own: [] },
  "membership:request:create": { any: OFFICERS, own: [] },
  "api_key:manage": { any: OFFICERS, own: [] },
} satisfies Record<string, { any: readonly Role[]; own: readonly Role[] }>;

export type Action = keyof typeof POLICY;

export interface Resource {
  organizationId: string;
  createdById?: string;
}

export function can(actor: Actor, action: Action, resource: Resource): boolean {
  if (resource.organizationId !== actor.organizationId) return false;
  if (!actor.scopes.includes("*") && !actor.scopes.includes(action)) return false;
  const rule: { any: readonly Role[]; own: readonly Role[] } = POLICY[action];
  return rule.any.includes(actor.role) || (rule.own.includes(actor.role) && resource.createdById === actor.userId);
}

/**
 * Only an owner hands out or takes back access above instructor, auditor, and member. Both arguments as
 * stored: one role, or several separated by commas.
 */
export function canGrant(actorRole: string, role: string): boolean {
  const list = (value: string) => value.split(",").map((part) => part.trim());
  return (
    list(actorRole).includes("owner") ||
    list(role).every((part) => part === "instructor" || part === "auditor" || part === "member")
  );
}

export function authorize(actor: Actor, action: Action, resource: Resource): void {
  if (!can(actor, action, resource)) throw new ForbiddenError(`Role "${actor.role}" cannot ${action}`);
}
