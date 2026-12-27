import { ConflictError, causeText, DomainError } from "../errors.ts";

// Typed bookkeeping errors. Each has its own code, so the UI can explain it (see `@capp/i18n/errors`).

export class UnbalancedEntryError extends DomainError {
  constructor(message = "Journal entry does not balance") {
    super("UNBALANCED_ENTRY", message);
  }
}

export class CashLimitExceededError extends DomainError {
  constructor(message = "Cash payments must stay below the legal limit") {
    super("CASH_LIMIT_EXCEEDED", message);
  }
}

export class PeriodClosedError extends DomainError {
  constructor(message = "The accounting period is closed") {
    super("PERIOD_CLOSED", message);
  }
}

export class DownstreamAllocationsExistError extends DomainError {
  constructor(message = "A later payment is allocated to this operation: void that payment first") {
    super("DOWNSTREAM_ALLOCATIONS", message);
  }
}

export class IdempotencyConflictError extends DomainError {
  constructor(message = "This idempotency key was already used with a different payload") {
    super("IDEMPOTENCY_CONFLICT", message);
  }
}

export class DraftOutdatedError extends DomainError {
  constructor(message = "This draft was saved before the operation changed: open it and save it again") {
    super("DRAFT_OUTDATED", message);
  }
}

export class DuplicateMembershipError extends DomainError {
  constructor(message = "This person already has a membership for that season") {
    super("DUPLICATE_MEMBERSHIP", message);
  }
}

export class NoOutingsLeftError extends DomainError {
  constructor(message = "No outing paid for in advance is left") {
    super("NO_OUTINGS_LEFT", message);
  }
}

export class PriceNotFoundError extends DomainError {
  constructor(message = "No price is configured for this item") {
    super("PRICE_NOT_FOUND", message);
  }
}

export class AmountBelowSharesError extends DomainError {
  constructor(message = "The amount is less than the part of the price collected for others") {
    super("AMOUNT_BELOW_SHARES", message);
  }
}

export class CommercialSharesError extends DomainError {
  constructor(message = "A price with a part collected for others cannot be charged as a commercial sale") {
    super("COMMERCIAL_SHARES", message);
  }
}

export class MixedReceivablesError extends DomainError {
  constructor(message = "One payment settles either membership charges or commercial invoices, not both") {
    super("MIXED_RECEIVABLES", message);
  }
}

export class PaymentMethodRequiredError extends DomainError {
  constructor(message = "Money is paid out: say how") {
    super("PAYMENT_METHOD_REQUIRED", message);
  }
}

/** The codes the database raises (triggers, unique indexes) → the domain error each one means. */
const LEDGER_ERRORS: [RegExp, () => DomainError][] = [
  [/JOURNAL_ENTRY_UNBALANCED/, () => new UnbalancedEntryError()],
  [/ACCOUNTING_PERIOD_CLOSED/, () => new PeriodClosedError()],
  [/DOWNSTREAM_ALLOCATIONS_EXIST/, () => new DownstreamAllocationsExistError()],
  [/dir_memberships/, () => new DuplicateMembershipError()],
  // Someone else settled, voided or approved the same thing between our read and our write.
  [
    /OVERALLOCATED|OPEN_ITEM_VOIDED|bk_allocations\.id|bk_journal_entries\.(source_operation|reverses_entry)_id/,
    () => new ConflictError(),
  ],
];

/** Rethrows a failed ledger write as the domain error it stands for; anything else passes through. */
export function rethrowLedgerError(error: unknown): never {
  const text = causeText(error);
  throw LEDGER_ERRORS.find(([pattern]) => pattern.test(text))?.[1]() ?? error;
}
