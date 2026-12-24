import { describe, expect, test } from "vitest";
import { ValidationError } from "../errors.ts";
import { asOffer, buildSplits, choosePrice, coursePrice, inForce, priceView, sharesOf } from "./prices.ts";
import type { PriceRow } from "./types.ts";

const price = (code: string, overrides: Partial<PriceRow> = {}): PriceRow => ({
  id: `prc_${code}`,
  code,
  name: code,
  grossAmountCents: 3000,
  validFrom: "2026-01-01",
  retiredOn: null,
  tagsJson: '["tessera"]',
  conditionsJson: "{}",
  defaultAccountCode: "4010",
  payableAccountCode: null,
  commercialAccountCode: null,
  commercialVatRateBps: 2200,
  splitsJson: null,
  ...overrides,
});
const uisp = price("UISP-2026", {
  splitsJson: JSON.stringify([
    { accountCode: "4010", amountCents: 1800 },
    { accountCode: "2040", partyCode: "UISP", amountCents: 1200 },
  ]),
});
const codes = (prices: PriceRow[], wanted: Parameters<typeof choosePrice>[1]) =>
  choosePrice(prices.map(asOffer), wanted)?.code;

test("a price is in force from its first day up to the day before it is retired", () => {
  const retired = { validFrom: "2026-01-01", retiredOn: "2026-07-01" };
  expect(["2025-12-31", "2026-01-01", "2026-06-30", "2026-07-01"].map((date) => inForce(retired, date))).toEqual([
    false,
    true,
    true,
    false,
  ]);
  expect(inForce({ validFrom: "2026-01-01", retiredOn: null }, "2099-01-01")).toBe(true);
});

describe("choosePrice", () => {
  const outing = (code: string, conditions: object, validFrom = "2026-01-01") =>
    price(code, { tagsJson: '["uscita"]', conditionsJson: JSON.stringify(conditions), validFrom });

  test("the most specific price whose conditions hold, of the tag asked for", () => {
    const prices = [
      outing("ANY", {}),
      outing("TWO", { headcount: "2" }),
      outing("TWO-IST", { headcount: "2", role: "instructor" }),
      price("CARD"),
    ];
    expect(codes(prices, { tag: "uscita", facts: { headcount: "2", role: "member" } })).toBe("TWO");
    expect(codes(prices, { tag: "uscita", facts: { headcount: "2", role: "instructor" } })).toBe("TWO-IST");
    expect(codes(prices, { tag: "uscita", facts: { headcount: "3" } })).toBe("ANY");
    expect(codes(prices, { tag: "tessera" })).toBe("CARD");
    expect(codes(prices, { tag: "noleggio" })).toBeUndefined();
  });

  test("between equally specific prices the later one wins; on the same day, none does", () => {
    const old = outing("OLD", { headcount: "2" });
    expect(
      codes([old, outing("NEW", { headcount: "2" }, "2027-01-01")], { tag: "uscita", facts: { headcount: "2" } }),
    ).toBe("NEW");
    expect(
      codes([old, outing("TWIN", { headcount: "2" })], { tag: "uscita", facts: { headcount: "2" } }),
    ).toBeUndefined();
  });

  test("a code picks that price, but only among those of the tag whose conditions hold", () => {
    const prices = [outing("A", {}), outing("B", { headcount: "2" }), price("CARD")];
    expect(codes(prices, { tag: "uscita", code: "A", facts: { headcount: "2" } })).toBe("A");
    expect(codes(prices, { tag: "uscita", code: "B", facts: { headcount: "2" } })).toBe("B");
    expect(codes(prices, { tag: "uscita", code: "B", facts: { headcount: "3" } })).toBeUndefined();
    expect(codes(prices, { tag: "uscita", code: "CARD" })).toBeUndefined();
  });
});

test("a screen that does not know who enrols still shows what a course costs", () => {
  const offers = [
    price("MEMBERS", { conditionsJson: '{"role":"member"}' }),
    price("SUNDAY", { grossAmountCents: 1200 }),
  ];
  const course = {
    defaultPriceCode: "MEMBERS",
    defaultPriceCents: null,
    variants: [{ code: "sun", priceCode: "SUNDAY" }, { code: "sat" }],
  };
  const cost = (options?: Parameters<typeof coursePrice>[2], own: number | null = null) =>
    coursePrice(offers.map(asOffer), { ...course, defaultPriceCents: own }, options).amountCents;
  expect([cost(), cost({ variant: "sat" }), cost({ variant: "sun" })]).toEqual([3000, 3000, 1200]);
  expect([cost({}, 2500), cost({ variant: "sat" }, 2500), cost({ variant: "sun" }, 2500)]).toEqual([2500, 2500, 1200]);
  expect(cost({ facts: { role: "instructor" } })).toBeUndefined();
});

describe("buildSplits", () => {
  const share = (partyId: string, amountCents: number, accountCode = "2040") => ({ accountCode, partyId, amountCents });

  test("stores who is owed what, not what the association keeps", () => {
    const shares = [share("pty_uisp", 1000), share("pty_partner", 2000, "5070")];
    expect(JSON.parse(buildSplits(3000, shares) ?? "[]")).toEqual(shares);
    expect(buildSplits(2000, [])).toBeNull();
  });

  test("refuses shares that exceed gross or are negative/non-integer", () => {
    expect(() => buildSplits(3000, [share("pty_uisp", 1500), share("pty_partner", 1501, "5070")])).toThrow(
      ValidationError,
    );
    expect(() => buildSplits(3000, [share("pty_uisp", -100)])).toThrow(ValidationError);
    expect(() => buildSplits(0, [])).toThrow(ValidationError);
    expect(() => buildSplits(10.5, [])).toThrow(ValidationError);
  });

  test("sharesOf leaves out the association's own part, which older rows list", () => {
    expect(sharesOf(uisp)).toEqual([{ accountCode: "2040", partyCode: "UISP", amountCents: 1200 }]);
    expect(sharesOf(price("PLAIN"))).toEqual([]);
  });
});

test("a price is shown with its tags, conditions and shares, without accounts", () => {
  const view = priceView(uisp, () => ({ id: "pty_uisp", displayName: "UISP" }));
  expect(view).toEqual({
    code: "UISP-2026",
    name: "UISP-2026",
    grossAmountCents: 3000,
    validFrom: "2026-01-01",
    retiredOn: null,
    tags: ["tessera"],
    conditions: {},
    shares: [{ partyId: "pty_uisp", name: "UISP", amountCents: 1200 }],
  });
  expect(priceView(uisp, () => undefined).shares).toEqual([]);
  expect(JSON.stringify(view)).not.toMatch(/4010|2040|accountCode/);
});
