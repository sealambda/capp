import { expect, test } from "vitest";
import { allocateInOrder, parseEuros } from "~/lib/money.ts";

test("euros are typed with a comma or a dot, and become integer cents", () => {
  expect(parseEuros("12,50")).toBe(1250);
  expect(parseEuros("12.5")).toBe(1250);
  expect(parseEuros(" 20 ")).toBe(2000);
  expect(parseEuros("0,07")).toBe(7);
  // 19.99 * 100 is 1998.9999… in floating point: the parser never multiplies a fraction.
  expect(parseEuros("19,99")).toBe(1999);
  for (const junk of ["", "abc", "-5", "1,234", "1.2.3", "12,", "1e3", "12345678"]) {
    expect(parseEuros(junk), junk).toBeUndefined();
  }
});

test("an amount is spread over open items in order, never beyond what each has open", () => {
  const items = [
    { openItemId: "a", amountCents: 5000 },
    { openItemId: "b", amountCents: 3000 },
    { openItemId: "c", amountCents: 2000 },
  ];
  expect(allocateInOrder(items, 6000)).toEqual([
    { openItemId: "a", amountCents: 5000 },
    { openItemId: "b", amountCents: 1000 },
  ]);
  // More than everything open: the excess is left out (it stays as credit on the server).
  expect(allocateInOrder(items, 99_999)).toEqual(items);
  expect(allocateInOrder(items, Number.POSITIVE_INFINITY)).toEqual(items);
  expect(allocateInOrder(items, 0)).toEqual([]);
});
