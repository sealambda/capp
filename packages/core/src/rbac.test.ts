import { describe, expect, test } from "vitest";
import { ForbiddenError } from "./errors.ts";
import { type Action, type Actor, authorize, can, canGrant, type Role } from "./rbac.ts";

const actor = (role: Role, scopes: string[] = ["*"]): Actor => ({
  userId: "me",
  organizationId: "org_1",
  role,
  scopes,
  channel: "ui",
});
const mine = { organizationId: "org_1", createdById: "me" };
const theirs = { organizationId: "org_1", createdById: "someone-else" };

// [action, resource, owner, admin, instructor, auditor, member]
const matrix: [Action, typeof mine, boolean, boolean, boolean, boolean, boolean][] = [
  ["member:invite", theirs, true, true, false, false, false],
  ["organization:update", theirs, true, true, false, false, false],
  ["organization:delete", theirs, true, false, false, false, false],
  ["directory:read", theirs, true, true, true, true, false],
  ["directory:party:create", theirs, true, true, true, false, false],
  ["directory:party:manage", theirs, true, true, false, false, false],
  ["directory:import", theirs, true, true, false, false, false],
  ["directory:staff_access:manage", theirs, true, true, false, false, false],
  ["directory:export", theirs, true, true, false, true, false],
  ["crm:read", theirs, true, true, false, true, false],
  ["crm:manage", theirs, true, true, false, false, false],
  ["crm:export", theirs, true, true, false, true, false],
  ["fleet:read", theirs, true, true, true, true, false],
  ["fleet:manage", theirs, true, true, false, false, false],
  ["courses:read", theirs, true, true, true, true, false],
  ["courses:manage", theirs, true, true, false, false, false],
  // Bookkeeping: owner = treasurer, admin = secretary, instructor = outings/drafts, member = portal-only.
  ["bk:outing:post", mine, true, true, true, false, false],
  ["bk:outing:post", theirs, true, true, false, false, false],
  ["bk:member_ops:post", theirs, true, true, false, false, false],
  ["bk:member_ops:draft", theirs, true, true, true, false, false],
  ["bk:treasury_ops:post", theirs, true, false, false, false, false],
  ["bk:treasury_ops:draft", theirs, true, true, false, false, false],
  ["bk:price:override", theirs, true, true, false, false, false],
  ["bk:draft:approve", theirs, true, true, false, false, false],
  ["bk:draft:discard", mine, true, true, true, false, false],
  ["bk:draft:discard", theirs, true, true, false, false, false],
  ["bk:operation:read", mine, true, true, true, true, false],
  ["bk:operation:read", theirs, true, true, false, true, false],
  ["bk:operation:void", mine, true, false, true, false, false],
  ["bk:operation:void", theirs, true, false, false, false, false],
  ["bk:open_items:read", theirs, true, true, false, true, false],
  ["bk:period:close", theirs, true, false, false, false, false],
  ["bk:prices:read", theirs, true, true, true, true, false],
  ["bk:prices:manage", theirs, true, true, false, false, false],
  ["bk:books:read", theirs, true, false, false, true, false],
  ["bk:reconcile", theirs, true, false, false, false, false],
  ["bk:party_balances:read", mine, true, true, true, true, false],
  ["bk:party_balances:read", theirs, true, true, false, true, false],
  // Portal actions: every role may access their own linked party.
  ["portal:read", mine, true, true, true, true, true],
  ["portal:read", theirs, false, false, false, false, false],
  ["portal:profile:update", mine, true, true, true, true, true],
  ["portal:profile:update", theirs, true, true, false, false, false],
  ["portal:membership:renew", mine, true, true, true, true, true],
  ["portal:membership:renew", theirs, false, false, false, false, false],
  // Medical certificates (GDPR Art. 9): officers and the member only; instructors and auditors excluded.
  ["medical_cert:read", mine, true, true, true, true, true],
  ["medical_cert:read", theirs, true, true, false, false, false],
  ["medical_cert:record", mine, true, true, true, true, true],
  ["medical_cert:record", theirs, true, true, false, false, false],
  ["medical_cert:review", theirs, true, true, false, false, false],
  // Membership management & API keys.
  ["membership:manage", theirs, true, true, false, false, false],
  ["membership:request:create", theirs, true, true, false, false, false],
  ["api_key:manage", theirs, true, true, false, false, false],
];

describe("RBAC matrix", () => {
  test.each(matrix)(
    "%s on %o → owner %s, admin %s, instructor %s, auditor %s, member %s",
    (action, resource, ...allowed) => {
      const roles: Role[] = ["owner", "admin", "instructor", "auditor", "member"];
      expect(roles.map((role) => can(actor(role), action, resource))).toEqual(allowed);
    },
  );

  test("canGrant enforces owner-only ceiling for owner and admin roles", () => {
    expect(canGrant("owner", "owner")).toBe(true);
    expect(canGrant("owner", "admin")).toBe(true);
    expect(canGrant("admin", "owner")).toBe(false);
    expect(canGrant("admin", "admin")).toBe(false);
    expect(canGrant("admin", "instructor")).toBe(true);
    expect(canGrant("admin", "auditor")).toBe(true);
    expect(canGrant("admin", "member")).toBe(true);
  });

  test("nobody acts on another organization's resource, whatever the role", () => {
    expect(can(actor("owner"), "directory:read", { organizationId: "org_2", createdById: "me" })).toBe(false);
  });

  test("scoped credentials are limited to their scopes", () => {
    const apiKey = actor("owner", ["directory:read"]);
    expect(can(apiKey, "directory:read", mine)).toBe(true);
    expect(can(apiKey, "organization:delete", mine)).toBe(false);
  });

  test("authorize throws ForbiddenError when denied", () => {
    expect(() => authorize(actor("member"), "organization:delete", theirs)).toThrow(ForbiddenError);
    expect(() => authorize(actor("instructor"), "organization:delete", theirs)).toThrow(ForbiddenError);
    expect(() => authorize(actor("owner"), "organization:delete", theirs)).not.toThrow();
  });
});
