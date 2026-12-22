import { describe, expect, test } from "vitest";
import { ValidationError } from "../errors.ts";
import { asOffer, buildSplits, choosePrice, inForce, priceView, sharesMapOf } from "./prices.ts";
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

describe("buildSplits", () => {
  const parse = (json: string | null) =>
    JSON.parse(json ?? "[]") as { accountCode: string; partyCode?: string; amountCents: number }[];

  test("leaves each federation its share and the association the rest", () => {
    expect(parse(buildSplits("4010", 3000, { UISP: 1200 }))).toEqual([
      { accountCode: "4010", amountCents: 1800 },
      { accountCode: "2040", partyCode: "UISP", amountCents: 1200 },
    ]);
    expect(parse(buildSplits("4010", 3000, { UISP: 3000 }))).toEqual([
      { accountCode: "2040", partyCode: "UISP", amountCents: 3000 },
    ]);
    expect(parse(buildSplits("4010", 3000, { UISP: 1000, FIV: 1500 }))).toEqual([
      { accountCode: "4010", amountCents: 500 },
      { accountCode: "2040", partyCode: "UISP", amountCents: 1000 },
      { accountCode: "2040", partyCode: "FIV", amountCents: 1500 },
    ]);
    // Zero shares are dropped; no active shares yields null.
    expect(buildSplits("4010", 2000, {})).toBeNull();
    expect(buildSplits("4010", 2000, { UISP: 0 })).toBeNull();
  });

  test("refuses shares that exceed gross or are negative/non-integer", () => {
    expect(() => buildSplits("4010", 3000, { UISP: 3001 })).toThrow(ValidationError);
    expect(() => buildSplits("4010", 3000, { UISP: -100 })).toThrow(ValidationError);
    expect(() => buildSplits("4010", 0, {})).toThrow(ValidationError);
    expect(() => buildSplits("4010", 10.5, {})).toThrow(ValidationError);
  });

  test("sharesMapOf extracts federation shares", () => {
    expect(sharesMapOf(uisp)).toEqual({ UISP: 1200 });
    expect(sharesMapOf(price("PLAIN"))).toEqual({});
  });
});

test("a price is shown with its tags, conditions and shares, without accounts", () => {
  const view = priceView(uisp);
  expect(view).toEqual({
    code: "UISP-2026",
    name: "UISP-2026",
    grossAmountCents: 3000,
    validFrom: "2026-01-01",
    retiredOn: null,
    tags: ["tessera"],
    conditions: {},
    shares: [{ partyCode: "UISP", amountCents: 1200 }],
  });
  expect(JSON.stringify(view)).not.toMatch(/4010|2040|accountCode/);
});
