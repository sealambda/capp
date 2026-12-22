import { expect, test } from "vitest";
import { newId } from "./id.ts";

test("newId is prefixed, unique and sorts by creation time", async () => {
  const first = newId("pty");
  await new Promise((resolve) => setTimeout(resolve, 2));
  const second = newId("pty");
  expect(first).toMatch(/^pty_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
  expect(first).not.toBe(second);
  expect(first < second).toBe(true);
});

test("ids made within one millisecond still sort in the order they were made", () => {
  const ids = Array.from({ length: 10_000 }, () => newId("tst"));
  expect([...ids].sort()).toEqual(ids);
  expect(new Set(ids).size).toBe(ids.length);
});
