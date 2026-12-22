import { expect, test } from "vitest";
import { isWorkHome } from "~/lib/areas.ts";

test("an instructor always has a home to log an outing from, and only one", () => {
  const own = { id: "own", self: true };
  const child = { id: "child", self: false };
  expect(isWorkHome("instructor", [own, child], "own")).toBe(true);
  expect(isWorkHome("instructor", [own, child], "child")).toBe(false);
  // Not linked to their own person yet: with nobody to act for, and with a child.
  expect(isWorkHome("instructor", [], undefined)).toBe(true);
  expect(isWorkHome("instructor", [child], "child")).toBe(true);
  expect(isWorkHome("member", [own], "own")).toBe(false);
});
