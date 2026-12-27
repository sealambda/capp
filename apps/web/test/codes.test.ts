import { expect, test } from "vitest";
import { codeFrom } from "../src/lib/codes.ts";

test("a code is made from a name, and is never one already taken", () => {
  expect(codeFrom("Corso vela base 2027")).toBe("CORSO-VELA-BASE-2027");
  expect(codeFrom("Attività è là!")).toBe("ATTIVITA-E-LA");
  expect(codeFrom("Vela", ["VELA", "VELA-2"])).toBe("VELA-3");
  expect(codeFrom("日本")).toBe("X");
  expect(codeFrom("Patente nautica entro 12 miglia, motore", []).length).toBeLessThanOrEqual(32);
});
