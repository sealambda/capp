/** Domain error codes and the HTTP status each maps to. The codes are also valid oRPC error codes. */
const STATUS = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
  CONFLICT: 409,
  TOO_MANY_REQUESTS: 429,
  // Bookkeeping (thrown from ./bookkeeping/errors.ts): each gets its own message in the UI.
  CASH_LIMIT_EXCEEDED: 400,
  MEMBERSHIP_REQUIRED: 400,
  PRICE_NOT_FOUND: 400,
  AMOUNT_BELOW_SHARES: 400,
  MIXED_RECEIVABLES: 400,
  PAYMENT_METHOD_REQUIRED: 400,
  DUPLICATE_MEMBERSHIP: 409,
  IDEMPOTENCY_CONFLICT: 409,
  PERIOD_CLOSED: 409,
  DOWNSTREAM_ALLOCATIONS: 409,
  UNBALANCED_ENTRY: 500,
  // Directory.
  LAST_OWNER: 409,
  TAX_CODE_TAKEN: 409,
} as const;

type DomainErrorCode = keyof typeof STATUS;

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = STATUS[code];
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = "Authentication required") {
    super("UNAUTHORIZED", message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = "You are not allowed to do this") {
    super("FORBIDDEN", message);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = "Not found") {
    super("NOT_FOUND", message);
  }
}

export class ValidationError extends DomainError {
  constructor(message = "Invalid input") {
    super("BAD_REQUEST", message);
  }
}

export class ConflictError extends DomainError {
  constructor(message = "Conflict") {
    super("CONFLICT", message);
  }
}

export class TooManyRequestsError extends DomainError {
  constructor(message = "Too many requests: try again later") {
    super("TOO_MANY_REQUESTS", message);
  }
}

export class TaxCodeTakenError extends DomainError {
  constructor(message = "Another person in the directory already has that tax code") {
    super("TAX_CODE_TAKEN", message);
  }
}

/** Drivers wrap the SQLite message at different depths: the text of the whole `cause` chain. */
export function causeText(error: unknown): string {
  let text = "";
  for (let cause = error; cause instanceof Error; cause = cause.cause) text += `${cause.message}\n`;
  return text;
}

/** Rethrows a failed write of a party: a tax code belongs to one person per organization. */
export function rethrowPartyError(error: unknown): never {
  throw /UNIQUE constraint failed:.*dir_party_identifiers/.test(causeText(error)) ? new TaxCodeTakenError() : error;
}

/** Demoting or removing the organization's only owner would leave nobody able to run it. */
export class LastOwnerError extends DomainError {
  constructor(message = "The organization needs at least one owner") {
    super("LAST_OWNER", message);
  }
}
