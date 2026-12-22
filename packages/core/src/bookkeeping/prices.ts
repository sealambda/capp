import { z } from "zod";
import { ValidationError } from "../errors.ts";
import { type MoneyCents, type PriceRow, type PriceShare, parseJson } from "./types.ts";

// A price stands on its own and is known by its code. Admins can add (from scratch or from an
// existing price), edit, and delete prices. Recorded operations carry their own price snapshot,
// so history does not move.

/** Who a price is shared with. Rows written before 2026-12-22 also list the club's own part, without a party. */
export const sharesOf = (price: PriceRow): PriceShare[] =>
  parseJson<(Omit<PriceShare, "partyCode"> & { partyCode?: string })[]>(price.splitsJson ?? "[]").flatMap(
    ({ partyCode, ...share }) => (partyCode ? [{ ...share, partyCode }] : []),
  );
const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);

/** Preset account/tag/VAT mappings when creating a price from scratch. */
export const PRICE_KINDS = {
  card: {
    tags: ["tessera"],
    defaultAccountCode: "4010",
    payableAccountCode: null,
    commercialAccountCode: null,
    commercialVatRateBps: 0,
  },
  licence_course: {
    tags: ["corso", "patente"],
    defaultAccountCode: "4020",
    payableAccountCode: null,
    commercialAccountCode: null,
    commercialVatRateBps: 0,
  },
  sailing_course: {
    tags: ["corso", "vela"],
    defaultAccountCode: "4030",
    payableAccountCode: null,
    commercialAccountCode: null,
    commercialVatRateBps: 0,
  },
  outing: {
    tags: ["uscita"],
    defaultAccountCode: "4030",
    payableAccountCode: null,
    commercialAccountCode: "4110",
    commercialVatRateBps: 2200,
  },
  rental: {
    tags: ["noleggio"],
    defaultAccountCode: "4040",
    payableAccountCode: null,
    commercialAccountCode: "4110",
    commercialVatRateBps: 2200,
  },
  instructor_reimbursement: {
    tags: ["rimborso-uscita"],
    defaultAccountCode: "5010",
    payableAccountCode: "2010",
    commercialAccountCode: null,
    commercialVatRateBps: 0,
  },
} as const;

export type PriceKind = keyof typeof PRICE_KINDS;

/** In force on `date`: started, and not retired yet (`retiredOn` is the first day it no longer is). */
export const inForce = (price: { validFrom: string; retiredOn: string | null }, date: string) =>
  price.validFrom <= date && (price.retiredOn === null || date < price.retiredOn);

type Offer = { code: string; validFrom: string; tags: readonly string[]; conditions: Record<string, string> };

/**
 * The price of `tag` an operation gets, among those in force whose conditions all hold for
 * `facts`: the one `code` picks, or else the most specific (most conditions, then the latest
 * start). `undefined` when none fits, or two fit equally well.
 */
export function choosePrice<T extends Offer>(
  offers: readonly T[],
  wanted: { tag: string; facts?: Record<string, string>; code?: string | undefined },
): T | undefined {
  const facts = new Map(Object.entries(wanted.facts ?? {}));
  const fitting = offers.filter(
    (offer) =>
      offer.tags.includes(wanted.tag) &&
      Object.entries(offer.conditions).every(([name, value]) => facts.get(name) === value),
  );
  if (wanted.code !== undefined) return fitting.find((offer) => offer.code === wanted.code);
  const [best, next] = fitting
    .map((offer) => ({ offer, specificity: Object.keys(offer.conditions).length }))
    .sort((a, b) => b.specificity - a.specificity || b.offer.validFrom.localeCompare(a.offer.validFrom));
  if (next && next.specificity === best?.specificity && next.offer.validFrom === best.offer.validFrom) return undefined;
  return best?.offer;
}

/** A stored price as the compiler and the form match it. */
export const asOffer = (price: PriceRow) => ({
  ...price,
  tags: parseJson<string[]>(price.tagsJson),
  conditions: parseJson<Record<string, string>>(price.conditionsJson),
});

/** What people see of a price: never its accounts, only the federations' shares. */
export const priceView = (price: PriceRow) => {
  const { code, name, grossAmountCents, validFrom, retiredOn, tags, conditions } = asOffer(price);
  return {
    code,
    name,
    grossAmountCents,
    validFrom,
    retiredOn,
    tags,
    conditions,
    shares: sharesOf(price).map(({ partyCode, amountCents }) => ({ partyCode, amountCents })),
  };
};

/**
 * Builds `splitsJson` for a price of `gross` cents with federation pass-through `shares`.
 * Zero-valued shares are dropped; remaining shares must be positive and fit within `gross`.
 * What the association keeps is worked out when the price is charged.
 */
export function buildSplits(gross: MoneyCents, shares: Record<string, MoneyCents>): string | null {
  if (!Number.isInteger(gross) || gross <= 0) {
    throw new ValidationError("A price must be positive, and its shares must fit within it");
  }
  const active = Object.entries(shares).filter(([, amountCents]) => amountCents !== 0);
  if (active.length === 0) return null;
  if (active.some(([, amountCents]) => !Number.isInteger(amountCents) || amountCents < 0)) {
    throw new ValidationError("A price must be positive, and its shares must fit within it");
  }
  const owed = sum(active.map(([, amountCents]) => amountCents));
  if (owed > gross) {
    throw new ValidationError("A price must be positive, and its shares must fit within it");
  }
  return JSON.stringify(
    active.map(([partyCode, amountCents]): PriceShare => ({ accountCode: "2040", partyCode, amountCents })),
  );
}

/** Existing federation shares map on a stored price row. */
export const sharesMapOf = (price: PriceRow): Record<string, MoneyCents> =>
  Object.fromEntries(sharesOf(price).map(({ partyCode, amountCents }) => [partyCode, amountCents]));

const day = z.iso.date();
const name = z.string().trim().min(1).max(120);
const tags = z
  .array(z.string().trim().toLowerCase().min(1).max(40))
  .max(20)
  .transform((list) => [...new Set(list)]);
const conditions = z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(64));
const cents = z.number().int().positive().max(1_000_000_000);
const shareCents = z.number().int().nonnegative().max(1_000_000_000);
const priceKindKeys = Object.keys(PRICE_KINDS) as [PriceKind, ...PriceKind[]];

export function checkPriceInput(
  value: { from?: string | undefined; kind?: PriceKind | undefined; replace?: boolean | undefined },
  ctx: z.RefinementCtx,
): void {
  if (!value.from && !value.kind) {
    ctx.addIssue({ code: "custom", path: ["kind"], message: "Choose a price kind or copy an existing price" });
  }
  if (value.replace && !value.from) {
    ctx.addIssue({ code: "custom", path: ["replace"], message: "Only a copied price can replace its source" });
  }
}

/** A new price: either cloned from an existing one (`from`) or created from scratch with a `kind` preset. */
export const priceInput = z
  .object({
    from: z.string().min(1).max(64).optional(),
    kind: z.enum(priceKindKeys).optional(),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9-]{0,63}$/),
    name,
    grossAmountCents: cents,
    validFrom: day,
    tags: tags.optional(),
    conditions: conditions.optional(),
    /** The part owed onwards to a federation, by its code (0 drops that share). */
    shares: z.record(z.string().max(32), shareCents).optional(),
    /** Retire `from` on the day the new price starts. */
    replace: z.boolean().default(false),
  })
  .superRefine(checkPriceInput);

/** What can change on a price. `retiredOn: null` brings a retired price back. */
export const pricePatch = z
  .object({
    name,
    grossAmountCents: cents,
    validFrom: day,
    tags,
    conditions,
    shares: z.record(z.string().max(32), shareCents),
    retiredOn: day.nullable(),
  })
  .partial();
