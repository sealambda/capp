import { ConflictError, ForbiddenError, NotFoundError, type StaffAccessPort, ValidationError } from "@capp/core";
import { isAPIError } from "better-auth/api";
import type { Auth } from "./index.ts";

/** Better Auth's refusals, as the domain errors the API already knows how to answer. */
async function asDomainError<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (!isAPIError(error)) throw error;
    const message = error.body?.message ?? error.message;
    if (error.statusCode === 403) throw new ForbiddenError(message);
    if (error.statusCode === 404) throw new NotFoundError(message);
    if (error.statusCode === 409) throw new ConflictError(message);
    throw new ValidationError(message);
  }
}

/**
 * The directory's dashboard-access port, acting as the signed-in caller (`headers`): Better Auth
 * checks its own permissions on top of the directory's, and sends the invitation email.
 */
export function createStaffAccess(auth: Auth, headers: Headers, organizationId: string): StaffAccessPort {
  return {
    invite: async ({ email, role, resend = false }) =>
      (await asDomainError(auth.api.createInvitation({ headers, body: { email, role, organizationId, resend } }))).id,
    cancelInvitation: async (invitationId) => {
      await asDomainError(auth.api.cancelInvitation({ headers, body: { invitationId } }));
    },
    updateMemberRole: async (memberId, role) => {
      await asDomainError(auth.api.updateMemberRole({ headers, body: { memberId, role, organizationId } }));
    },
    removeMember: async (memberId) => {
      await asDomainError(auth.api.removeMember({ headers, body: { memberIdOrEmail: memberId, organizationId } }));
    },
  };
}
