import { defaultAc, defaultRoles } from "better-auth/plugins/organization/access";

// Shared by the server plugin and the browser client, which must agree on the role names.
// `instructor` has staff/outing permissions; `member` is portal-only; `auditor` is read-only.
export const roles = {
  ...defaultRoles,
  instructor: defaultAc.newRole({}),
  auditor: defaultAc.newRole({}),
};
