import { parseJson } from "../bookkeeping/types.ts";
import { ValidationError } from "../errors.ts";

export interface CardTypeRule {
  code: string;
  name: string;
  description: string | null;
  isBase: boolean;
  requiresMedicalCert: boolean;
  /** Whether people can ask for it themselves; otherwise only the staff give it. */
  requestable: boolean;
  federationPartyCode: string | null;
  periodEndMonth: number;
  periodEndDay: number;
  graceDays: number;
  sortOrder: number;
  active: boolean;
}

/** The cards someone may ask for when joining or renewing: the base one always, as nobody joins without it. */
export const requestableCards = <T extends Pick<CardTypeRule, "isBase" | "requestable">>(cards: readonly T[]) =>
  cards.filter((card) => card.isBase || card.requestable);

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Formats a UTC Date as YYYY-MM-DD. */
function formatIsoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Parses a YYYY-MM-DD string as a UTC Date at midnight. */
function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) throw new ValidationError(`Invalid date: ${iso}`);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Adds `days` calendar days to an ISO YYYY-MM-DD date string. */
function addDays(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return formatIsoDate(date);
}

/**
 * Computes the validity window for a card purchased on `purchaseDate` under `seasonYear`.
 *
 * - For a card ending on e.g. Aug 31 (UISP): if purchased on 2026-06-10 for seasonYear 2026,
 *   `validTo` is `2026-08-31`. If purchased on 2026-09-15 for seasonYear 2026 (current calendar
 *   year already past Aug 31), rolls forward to `2027-08-31`.
 * - For a card ending on Dec 31 with 31 grace days (FIV): `validTo` is `2026-12-31`,
 *   `graceUntil` is `2027-01-31`.
 * - A season is sold at most one calendar year ahead: a typo must not make a card that lasts decades.
 */
export function computeCardValidity(
  rule: Pick<CardTypeRule, "periodEndMonth" | "periodEndDay" | "graceDays">,
  seasonYear: number,
  purchaseDate: string,
): { validFrom: string; validTo: string; graceUntil: string } {
  const mmdd = `${pad2(rule.periodEndMonth)}-${pad2(rule.periodEndDay)}`;
  let validTo = `${seasonYear}-${mmdd}`;
  const purchaseYear = Number(purchaseDate.slice(0, 4));
  if (seasonYear > purchaseYear + 1) throw new ValidationError("That season is too far ahead");
  if (purchaseDate > validTo) {
    if (seasonYear < purchaseYear) {
      throw new ValidationError("The date is after the end of that season");
    }
    validTo = `${seasonYear + 1}-${mmdd}`;
  }
  const graceUntil = rule.graceDays > 0 ? addDays(validTo, rule.graceDays) : validTo;
  return { validFrom: purchaseDate, validTo, graceUntil };
}

/** The card is for that season, or was sold late under the season before and lasts through this one. */
export const coversSeason = (card: { seasonYear: number; validTo: string }, seasonYear: number) =>
  card.seasonYear === seasonYear || card.validTo.startsWith(`${seasonYear}-`);

/** Default season year for a single card rule on `onDate` (rolls forward once past its end date). */
export function defaultSeasonYearForCard(
  rule: Pick<CardTypeRule, "periodEndMonth" | "periodEndDay">,
  onDate: string,
): number {
  const year = Number(onDate.slice(0, 4));
  const endThisYear = `${year}-${pad2(rule.periodEndMonth)}-${pad2(rule.periodEndDay)}`;
  return onDate <= endThisYear ? year : year + 1;
}

/**
 * Default season year for a card selection on `onDate`, matching Italian club convention:
 * - Prefers the club's base card when present (e.g. one ending Aug 31 -> 2027 from Sep 1).
 * - Otherwise follows the calendar-year card (FIV) or the first rule.
 */
export function defaultSeasonYear(
  cardRules: readonly (Pick<CardTypeRule, "periodEndMonth" | "periodEndDay"> & { isBase?: boolean })[],
  onDate: string,
) {
  const base = cardRules.find((r) => r.isBase);
  if (base) return defaultSeasonYearForCard(base, onDate);
  const year = Number(onDate.slice(0, 4));
  const fivLike = cardRules.find((r) => r.periodEndMonth === 12 && r.periodEndDay === 31);
  if (fivLike) return year;
  const first = cardRules[0];
  if (!first) return year;
  return defaultSeasonYearForCard(first, onDate);
}

/**
 * Italian sports medical certificate validity: lasts 1 year from `issuedOn`, inclusive of the
 * issue day, so one issued on `2025-12-19` is valid through `2026-12-18`.
 */
export function computeCertificateExpiry(issuedOn: string): string {
  const [y, m, d] = issuedOn.split("-").map(Number);
  if (!y || !m || !d) throw new ValidationError(`Invalid certificate issue date: ${issuedOn}`);
  const lastDay = new Date(Date.UTC(y + 1, m - 1, d - 1));
  return formatIsoDate(lastDay);
}

/** The days a certificate runs, from what is known of it: a club's list often has only the last one. */
export function certificateDates(
  given: { issuedOn?: string | null | undefined; expiresOn?: string | null | undefined },
  onDate: string,
): { issuedOn: string | null; expiresOn: string } {
  const issuedOn = given.issuedOn ?? null;
  if (issuedOn && issuedOn > onDate) throw new ValidationError("Certificate issue date cannot be in the future");
  const expiresOn = given.expiresOn ?? (issuedOn ? computeCertificateExpiry(issuedOn) : null);
  if (!expiresOn) throw new ValidationError("A certificate needs its issue date or its last day");
  if (issuedOn && expiresOn < issuedOn) throw new ValidationError("A certificate cannot expire before it was issued");
  // One lasts a year, two in some sports: a later day is a slip that would hide an expired certificate for years.
  if (expiresOn > `${Number(onDate.slice(0, 4)) + 2}${onDate.slice(4)}`) {
    throw new ValidationError("A certificate cannot expire more than two years from now");
  }
  return { issuedOn, expiresOn };
}

/** Classifies a party's medical certificate status relative to `onDate`. */
export function classifyMedicalCertStatus(
  certs: readonly { id: string; status: "pending_review" | "approved" | "rejected"; expiresOn: string }[],
  onDate: string,
  expiringSoonDays = 30,
): {
  valid: boolean;
  status: "valid" | "expiring_soon" | "expired" | "pending_review" | "rejected" | "missing";
  expiresOn: string | null;
  latestCertId: string | null;
} {
  const approved = certs.filter((c) => c.status === "approved").sort((a, b) => b.expiresOn.localeCompare(a.expiresOn));
  const bestApproved = approved[0];
  const pending = certs.find((c) => c.status === "pending_review");
  const rejected = certs.find((c) => c.status === "rejected");

  if (bestApproved && bestApproved.expiresOn >= onDate) {
    const threshold = addDays(onDate, expiringSoonDays);
    return {
      valid: true,
      status: bestApproved.expiresOn <= threshold ? "expiring_soon" : "valid",
      expiresOn: bestApproved.expiresOn,
      latestCertId: bestApproved.id,
    };
  }
  if (pending) {
    return {
      valid: false,
      status: "pending_review",
      expiresOn: bestApproved?.expiresOn ?? null,
      latestCertId: pending.id,
    };
  }
  if (bestApproved) {
    return {
      valid: false,
      status: "expired",
      expiresOn: bestApproved.expiresOn,
      latestCertId: bestApproved.id,
    };
  }
  if (rejected) {
    return {
      valid: false,
      status: "rejected",
      expiresOn: null,
      latestCertId: rejected.id,
    };
  }
  return { valid: false, status: "missing", expiresOn: null, latestCertId: null };
}

/** Extracts a `cardType -> grossAmountCents` map from prices tagged `"tessera"`. */
export function cardPricesByType(
  prices: readonly { tagsJson: string; conditionsJson: string; grossAmountCents: number }[],
): Map<string, number> {
  const cardPrices = new Map<string, number>();
  for (const price of prices) {
    const tags = parseJson<string[]>(price.tagsJson);
    if (!tags.includes("tessera")) continue;
    const cond = parseJson<Record<string, string>>(price.conditionsJson);
    if (cond.cardType) cardPrices.set(cond.cardType, price.grossAmountCents);
  }
  return cardPrices;
}

/** Shared clock and RBAC resource builders for membership services. */
export function membershipScope(organizationId: string, nowFn?: () => number) {
  const now = nowFn ?? Date.now;
  const organization = { organizationId };
  const ownedBy = (userId: string | null) => ({ ...organization, ...(userId ? { createdById: userId } : {}) });
  return { now, organization, ownedBy };
}

/** True when the person born on `birthDate` (YYYY-MM-DD) is strictly under 18 on `onDate`. */
export function isMinorOn(birthDate: string, onDate: string): boolean {
  const [by, bm, bd] = birthDate.split("-").map(Number);
  const [oy, om, od] = onDate.split("-").map(Number);
  if (!by || !bm || !bd || !oy || !om || !od) return false;
  const age = oy - by - (om < bm || (om === bm && od < bd) ? 1 : 0);
  return age < 18;
}

/** Deterministic Italian bank transfer reference (`causale`). */
export function computeTransferReference(params: {
  seasonYear: number;
  cardCodes: readonly string[];
  cardTypes: readonly Pick<CardTypeRule, "code" | "isBase">[];
  displayName: string;
}): string {
  // The base card goes without saying: everyone has it.
  const extras = params.cardCodes
    .filter((code) => !params.cardTypes.some((c) => c.isBase && c.code === code))
    .join("+");
  return [`Tesseramento ${params.seasonYear}`, extras, params.displayName ? `- ${params.displayName.trim()}` : ""]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ");
}
