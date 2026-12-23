import { expect, test } from "vitest";
import {
  CashLimitExceededError,
  DownstreamAllocationsExistError,
  IdempotencyConflictError,
  MixedReceivablesError,
  PaymentMethodRequiredError,
  PeriodClosedError,
  UnbalancedEntryError,
} from "./bookkeeping/errors.ts";
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  LastOwnerError,
  NotFoundError,
  TaxCodeTakenError,
  TooManyRequestsError,
  UnauthorizedError,
  ValidationError,
} from "./errors.ts";
import { createTenantStorage, emptyTenantStorage } from "./storage.ts";

test.each([
  [new UnauthorizedError(), "UNAUTHORIZED", 401],
  [new ForbiddenError(), "FORBIDDEN", 403],
  [new NotFoundError(), "NOT_FOUND", 404],
  [new ValidationError(), "BAD_REQUEST", 400],
  [new ConflictError(), "CONFLICT", 409],
  [new CashLimitExceededError(), "CASH_LIMIT_EXCEEDED", 400],
  [new IdempotencyConflictError(), "IDEMPOTENCY_CONFLICT", 409],
  [new PeriodClosedError(), "PERIOD_CLOSED", 409],
  [new DownstreamAllocationsExistError(), "DOWNSTREAM_ALLOCATIONS", 409],
  [new UnbalancedEntryError(), "UNBALANCED_ENTRY", 500],
  [new MixedReceivablesError(), "MIXED_RECEIVABLES", 400],
  [new PaymentMethodRequiredError(), "PAYMENT_METHOD_REQUIRED", 400],
  [new LastOwnerError(), "LAST_OWNER", 409],
  [new TaxCodeTakenError(), "TAX_CODE_TAKEN", 409],
  [new TooManyRequestsError(), "TOO_MANY_REQUESTS", 429],
])("%o maps to %s / %i", (error, code, status) => {
  expect(error).toBeInstanceOf(DomainError);
  expect(error).toMatchObject({ code, status, name: error.constructor.name });
});

test("tenant storage keeps every key under the organization's prefix", async () => {
  const keys = new Set<string>();
  const storage = createTenantStorage(
    {
      put: async (key) => {
        keys.add(key);
        return { key, size: 0, etag: "etag" };
      },
      get: async () => null,
      delete: async (gone) => {
        for (const key of [gone].flat()) keys.delete(key);
      },
      list: async (prefix) => ({ keys: [...keys].filter((key) => key.startsWith(prefix)) }),
    },
    "org_1",
  );
  expect((await storage.put("docs/a.txt", "hi")).key).toBe("docs/a.txt");
  expect([...keys]).toEqual(["org/org_1/docs/a.txt"]);
  expect(await storage.list("docs/")).toEqual({ keys: ["docs/a.txt"] });
  await storage.delete("docs/a.txt");
  expect(keys.size).toBe(0);

  keys.add("org/org_2/theirs.txt");
  await storage.put("docs/a.txt", "hi");
  await storage.put("b.txt", "hi");
  await emptyTenantStorage(storage);
  expect([...keys]).toEqual(["org/org_2/theirs.txt"]);
});
