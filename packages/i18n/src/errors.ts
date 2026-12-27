import type { DomainError } from "@capp/core";
import { m } from "./generated/messages.js";
import type { Locale } from "./generated/runtime.js";

/** `@capp/core` only knows codes. Adding a code there fails this file's typecheck until it is translated. */
const domain = {
  UNAUTHORIZED: m.error_unauthorized,
  FORBIDDEN: m.error_forbidden,
  NOT_FOUND: m.error_not_found,
  BAD_REQUEST: m.error_bad_request,
  CONFLICT: m.error_conflict,
  TOO_MANY_REQUESTS: m.error_too_many_requests,
  CASH_LIMIT_EXCEEDED: m.error_cash_limit,
  PRICE_NOT_FOUND: m.error_price_not_found,
  AMOUNT_BELOW_SHARES: m.error_amount_below_shares,
  COMMERCIAL_SHARES: m.error_commercial_shares,
  DUPLICATE_MEMBERSHIP: m.error_duplicate_membership,
  NO_OUTINGS_LEFT: m.error_no_outings_left,
  DRAFT_OUTDATED: m.error_draft_outdated,
  IDEMPOTENCY_CONFLICT: m.error_idempotency_conflict,
  PERIOD_CLOSED: m.error_period_closed,
  DOWNSTREAM_ALLOCATIONS: m.error_downstream_allocations,
  UNBALANCED_ENTRY: m.error_unbalanced_entry,
  MIXED_RECEIVABLES: m.error_mixed_receivables,
  PAYMENT_METHOD_REQUIRED: m.error_payment_method_required,
  LAST_OWNER: m.error_last_owner,
  TAX_CODE_TAKEN: m.error_tax_code_taken,
  PARTY_CODE_TAKEN: m.error_party_code_taken,
} satisfies Record<DomainError["code"], unknown>;

/** Better Auth codes the app's forms run into; any other code gets the caller's `fallback`. */
const auth = {
  INVALID_EMAIL_OR_PASSWORD: m.auth_invalid_credentials,
  USER_ALREADY_EXISTS: m.auth_user_exists,
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: m.auth_user_exists,
  EMAIL_NOT_VERIFIED: m.auth_email_not_verified,
  ORGANIZATION_ALREADY_EXISTS: m.auth_org_exists,
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: m.auth_already_member,
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: m.auth_already_invited,
  YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION: m.auth_not_invitation_recipient,
};

// A Map, not an object lookup: the code comes from a response and must not reach `Object.prototype`.
const messages = new Map(Object.entries({ ...auth, ...domain }));

/**
 * The message for an error that carries a machine-readable `code`: a `DomainError`, the oRPC error
 * it becomes on the wire, or a Better Auth client error. The server's own `message` is never shown.
 */
export function translateDomainError(error: unknown, options: { fallback?: string; locale?: Locale } = {}): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  const message = typeof code === "string" ? messages.get(code) : undefined;
  return message?.({}, options) ?? options.fallback ?? m.error_unknown({}, options);
}
