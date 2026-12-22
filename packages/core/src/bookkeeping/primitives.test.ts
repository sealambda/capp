import { expect, test } from "vitest";
import { ValidationError } from "../errors.ts";
import { CashLimitExceededError } from "./errors.ts";
import { accounts, legs } from "./fixtures.ts";
import { createPrimitives } from "./primitives.ts";
import { parseJson } from "./types.ts";

function setup(regime398 = true) {
  let ids = 0;
  return createPrimitives({
    accounts,
    date: "2026-06-10",
    cashLimitCents: 99_999,
    regime398,
    newId: (prefix) => `${prefix}_${++ids}`,
  });
}
const charge = { partyId: "pty_1", description: "Uscita", incomeAccountCode: "4030", vatRateBps: 2200 };

test("an institutional charge debits members' receivables and credits the income account", () => {
  const primitives = setup();
  const settlement = primitives.charge({ ...charge, grossCents: 5000, commercial: false, boatId: "bot_1" });

  expect(legs(primitives.ledger.postings)).toEqual([
    ["1200", 5000],
    ["4030", -5000],
  ]);
  expect(primitives.ledger.postings.map((posting) => posting.fiscalNature)).toEqual(["institutional", "institutional"]);
  const [item] = primitives.ledger.openItems;
  expect(item).toMatchObject({ direction: "receivable", partyId: "pty_1", originalAmountCents: 5000 });
  expect(parseJson(item?.categorySplitsJson ?? "")).toEqual([
    { accountId: "acc_4030", fiscalNature: "institutional", boatId: "bot_1", amountCents: 5000 },
  ]);
  expect(settlement).toEqual({ openItemId: item?.id, amountCents: 5000, controlAccountCode: "1200" });
});

test("a commercial charge carves the VAT out of the gross amount", () => {
  const primitives = setup();
  primitives.charge({ ...charge, grossCents: 18_300, commercial: true, incomeAccountCode: "4110" });
  primitives.charge({ ...charge, grossCents: 5000, commercial: true, incomeAccountCode: "4110" });

  expect(legs(primitives.ledger.postings)).toEqual([
    ["1210", 18_300],
    ["4110", -15_000],
    ["2030", -3300],
    ["1210", 5000],
    // 5000 / 1.22 = 4098.36: the net is rounded, the VAT takes the remainder.
    ["4110", -4098],
    ["2030", -902],
  ]);
});

test("a charge with splits credits each one, on the party the split names", () => {
  const primitives = setup();
  primitives.charge({
    ...charge,
    grossCents: 5000,
    commercial: false,
    splits: [
      { accountCode: "4010", partyId: null, amountCents: 3800 },
      { accountCode: "2040", partyId: "pty_uisp", amountCents: 1200 },
    ],
  });

  expect(primitives.ledger.postings.map((posting) => [posting.amountCents, posting.partyId])).toEqual([
    [5000, "pty_1"],
    [-3800, "pty_1"],
    [-1200, "pty_uisp"],
  ]);
  expect(() =>
    primitives.charge({
      ...charge,
      grossCents: 5000,
      commercial: false,
      splits: [{ accountCode: "4010", partyId: null, amountCents: 1 }],
    }),
  ).toThrow(ValidationError);
});

test("a payment goes to the liquid account of its method, net of the provider's fee", () => {
  const primitives = setup();
  const paid = primitives.charge({ ...charge, grossCents: 5000, commercial: false });
  primitives.paymentReceived({
    partyId: "pty_1",
    amountCents: 8000,
    method: "satispay",
    feeCents: 100,
    counter: "receivables",
    settlements: [paid],
  });

  expect(legs(primitives.ledger.postings.slice(2))).toEqual([
    ["1030", 7900],
    ["5060", 100],
    // 5000 settle the charge, 3000 stay on the member as credit: one posting, same account.
    ["1200", -8000],
  ]);
  expect(primitives.ledger.allocations).toMatchObject([
    {
      openItemId: paid.openItemId,
      kind: "pos_payment",
      amountCents: 5000,
      settlementPostingId: primitives.ledger.postings[4]?.id,
    },
  ]);
});

test("cash is refused above the legal limit, in either direction", () => {
  const payment = { partyId: "pty_1", method: "cash", counter: "receivables" } as const;
  expect(() => setup().paymentReceived({ ...payment, amountCents: 100_000 })).toThrow(CashLimitExceededError);
  expect(() => setup().paymentReceived({ ...payment, amountCents: 99_999 })).not.toThrow();
  expect(() => setup().paymentMade({ amountCents: 100_000, method: "cash", counterAccountCode: "5040" })).toThrow(
    CashLimitExceededError,
  );
  expect(() => setup().paymentReceived({ ...payment, amountCents: 100_000, method: "bank_transfer" })).not.toThrow();
});

test("a deposit received is a liability, not a receivable", () => {
  const primitives = setup();
  primitives.paymentReceived({
    partyId: "pty_1",
    amountCents: 20_000,
    method: "cash",
    counter: "deposit",
    boatId: "bot_4",
  });

  expect(legs(primitives.ledger.postings)).toEqual([
    ["1000", 20_000],
    ["2050", -20_000],
  ]);
  expect(primitives.ledger.postings[1]).toMatchObject({ partyId: "pty_1", boatId: "bot_4" });
});

test("an accrual keeps input VAT inside the expense under L. 398/1991, apart otherwise", () => {
  const accrual = {
    partyId: "pty_2",
    description: "Fattura 12",
    amountCents: 12_200,
    expenseAccountCode: "5040",
    payableAccountCode: "2020",
    inputVatCents: 2200,
  };
  const forfait = setup(true);
  forfait.accrual(accrual);
  expect(legs(forfait.ledger.postings)).toEqual([
    ["5040", 12_200],
    ["2020", -12_200],
  ]);
  expect(forfait.ledger.openItems[0]).toMatchObject({ direction: "payable", originalAmountCents: 12_200 });

  const ordinary = setup(false);
  ordinary.accrual(accrual);
  expect(legs(ordinary.ledger.postings)).toEqual([
    ["5040", 10_000],
    ["1300", 2200],
    ["2020", -12_200],
  ]);
});

test("money only leaves by cash, bank transfer or check", () => {
  const primitives = setup();
  primitives.paymentMade({ partyId: "pty_2", amountCents: 3000, method: "bank_transfer", counterAccountCode: "2010" });
  expect(legs(primitives.ledger.postings)).toEqual([
    ["2010", 3000],
    ["1010", -3000],
  ]);
  expect(() => primitives.paymentMade({ amountCents: 3000, method: "stripe", counterAccountCode: "5040" })).toThrow(
    ValidationError,
  );
});

test("a transfer moves value between two accounts, less a fee", () => {
  const primitives = setup();
  primitives.transfer({ amountCents: 10_000, fromAccountCode: "1030", toAccountCode: "1010", feeCents: 150 });
  expect(legs(primitives.ledger.postings)).toEqual([
    ["1010", 9850],
    ["5060", 150],
    ["1030", -10_000],
  ]);
});

test("every step balances and no posting is zero", () => {
  const primitives = setup();
  const paid = primitives.charge({ ...charge, grossCents: 5000, commercial: true });
  primitives.paymentReceived({
    partyId: "pty_1",
    amountCents: 5000,
    method: "cash",
    counter: "receivables",
    settlements: [paid],
  });
  primitives.transfer({ amountCents: 700, fromAccountCode: "1000", toAccountCode: "1010", feeCents: 0 });

  const { postings } = primitives.ledger;
  for (const step of new Set(postings.map((posting) => posting.stepIndex))) {
    const group = postings.filter((posting) => posting.stepIndex === step);
    expect(group.reduce((total, posting) => total + posting.amountCents, 0)).toBe(0);
  }
  expect(postings.every((posting) => posting.amountCents !== 0)).toBe(true);
  expect(() => primitives.transfer({ amountCents: 0, fromAccountCode: "1000", toAccountCode: "1010" })).toThrow(
    ValidationError,
  );
  expect(() => primitives.transfer({ amountCents: 10, fromAccountCode: "1000", toAccountCode: "9999" })).toThrow(
    ValidationError,
  );
});
