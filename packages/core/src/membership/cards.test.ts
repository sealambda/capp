import { describe, expect, test } from "vitest";
import { ValidationError } from "../errors.ts";
import {
  classifyMedicalCertStatus,
  computeCardValidity,
  computeCertificateExpiry,
  computeTransferReference,
  coversSeason,
  defaultSeasonYear,
  defaultSeasonYearForCard,
  isMinorOn,
} from "./cards.ts";

const UISP = { periodEndMonth: 8, periodEndDay: 31, graceDays: 0 };
const FIV = { periodEndMonth: 12, periodEndDay: 31, graceDays: 31 };

describe("membership card rules", () => {
  test("UISP expires on Aug 31 with no grace period", () => {
    expect(computeCardValidity(UISP, 2026, "2026-03-10")).toEqual({
      validFrom: "2026-03-10",
      validTo: "2026-08-31",
      graceUntil: "2026-08-31",
    });
  });

  test("UISP bought in September of same season year rolls forward to next Aug 31", () => {
    expect(computeCardValidity(UISP, 2026, "2026-09-15")).toEqual({
      validFrom: "2026-09-15",
      validTo: "2027-08-31",
      graceUntil: "2027-08-31",
    });
  });

  test("FIV expires on Dec 31 and stays valid through Jan 31 (31d grace)", () => {
    expect(computeCardValidity(FIV, 2026, "2026-02-01")).toEqual({
      validFrom: "2026-02-01",
      validTo: "2026-12-31",
      graceUntil: "2027-01-31",
    });
  });

  test("refuses a date after the end of an earlier season year", () => {
    expect(() => computeCardValidity(FIV, 2025, "2026-02-01")).toThrow(ValidationError);
  });

  test("refuses a season more than one calendar year ahead", () => {
    expect(computeCardValidity(UISP, 2027, "2026-06-01").validTo).toBe("2027-08-31");
    expect(() => computeCardValidity(UISP, 2028, "2026-12-31")).toThrow(ValidationError);
    expect(() => computeCardValidity(FIV, 2100, "2026-02-01")).toThrow(ValidationError);
  });

  test("a card sold late under one season covers the next one too", () => {
    const { validTo } = computeCardValidity(UISP, 2026, "2026-09-15");
    const card = { seasonYear: 2026, validTo };
    expect([2025, 2026, 2027, 2028].filter((year) => coversSeason(card, year))).toEqual([2026, 2027]);
  });

  test("defaultSeasonYear follows base card when present, otherwise FIV or first rule", () => {
    const CLUB = { isBase: true, periodEndMonth: 8, periodEndDay: 31, graceDays: 0 };
    expect(defaultSeasonYear([UISP], "2026-08-31")).toBe(2026);
    expect(defaultSeasonYear([UISP], "2026-09-01")).toBe(2027);
    expect(defaultSeasonYear([UISP, FIV], "2026-09-01")).toBe(2026);
    expect(defaultSeasonYear([CLUB, UISP, FIV], "2026-08-31")).toBe(2026);
    expect(defaultSeasonYear([CLUB, UISP, FIV], "2026-09-01")).toBe(2027);
    expect(defaultSeasonYearForCard(UISP, "2026-08-31")).toBe(2026);
    expect(defaultSeasonYearForCard(UISP, "2026-09-01")).toBe(2027);
    expect(defaultSeasonYearForCard(FIV, "2026-09-01")).toBe(2026);
    expect(defaultSeasonYearForCard(FIV, "2026-01-12")).toBe(2026);
  });
});

describe("medical certificates", () => {
  test("lasts one year minus one day from issue date", () => {
    expect(computeCertificateExpiry("2025-12-19")).toBe("2026-12-18");
    expect(computeCertificateExpiry("2026-01-01")).toBe("2026-12-31");
  });

  test("classifies valid, expiring_soon, pending_review, expired, rejected, missing", () => {
    expect(classifyMedicalCertStatus([], "2026-06-01")).toEqual({
      valid: false,
      status: "missing",
      expiresOn: null,
      latestCertId: null,
    });
    expect(
      classifyMedicalCertStatus([{ id: "c1", status: "approved", expiresOn: "2026-12-01" }], "2026-06-01"),
    ).toMatchObject({ valid: true, status: "valid", expiresOn: "2026-12-01" });
    expect(
      classifyMedicalCertStatus([{ id: "c1", status: "approved", expiresOn: "2026-06-20" }], "2026-06-01"),
    ).toMatchObject({ valid: true, status: "expiring_soon", expiresOn: "2026-06-20" });
    expect(
      classifyMedicalCertStatus([{ id: "c1", status: "approved", expiresOn: "2026-05-01" }], "2026-06-01"),
    ).toMatchObject({ valid: false, status: "expired", expiresOn: "2026-05-01" });
    expect(
      classifyMedicalCertStatus(
        [
          { id: "c1", status: "approved", expiresOn: "2026-05-01" },
          { id: "c2", status: "pending_review", expiresOn: "2027-05-01" },
        ],
        "2026-06-01",
      ),
    ).toMatchObject({ valid: false, status: "pending_review", expiresOn: "2026-05-01", latestCertId: "c2" });
    expect(
      classifyMedicalCertStatus([{ id: "c3", status: "rejected", expiresOn: "2027-05-01" }], "2026-06-01"),
    ).toMatchObject({ valid: false, status: "rejected", expiresOn: null, latestCertId: "c3" });
  });
});

describe("transfer reference", () => {
  test("builds deterministic causale", () => {
    const reference = (cardCodes: string[]) =>
      computeTransferReference({
        seasonYear: 2026,
        cardCodes,
        cardTypes: [
          { code: "OPEN", isBase: true },
          { code: "UISP", isBase: false },
        ],
        displayName: "Mario Rossi",
      });
    expect(reference(["OPEN", "UISP"])).toBe("Tesseramento 2026 UISP - Mario Rossi");
    expect(reference(["OPEN"])).toBe("Tesseramento 2026 - Mario Rossi");
  });
});

describe("minor detection", () => {
  test("detects under-18 boundary cleanly around birthday", () => {
    expect(isMinorOn("2008-06-15", "2026-06-14")).toBe(true);
    expect(isMinorOn("2008-06-15", "2026-06-15")).toBe(false);
    expect(isMinorOn("2012-01-01", "2026-12-20")).toBe(true);
    expect(isMinorOn("1994-06-15", "2026-12-20")).toBe(false);
    expect(isMinorOn("", "2026-12-20")).toBe(false);
  });
});
