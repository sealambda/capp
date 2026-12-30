import { z } from "zod";
import { ValidationError } from "../errors.ts";
import type { Capability } from "../modules/types.ts";
import { ACCOUNT } from "./primitives.ts";
import { type MoneyCents, type PriceRow, type PriceShare, parseJson } from "./types.ts";

// A price stands on its own and is known by its code. Admins can add (from scratch or from an
// existing price), edit, and delete prices. Recorded operations carry their own price snapshot,
// so history does not move.

/** Who a price is shared with. Rows written before 2026-12-22 also list the club's own part, without a party. */
export const sharesOf = (price: PriceRow): PriceShare[] =>
  parseJson<PriceShare[]>(price.splitsJson ?? "[]").filter((share) => "partyId" in share || "partyCode" in share);
const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);

/**
 * What a price can be for: the tag the recipes look it up by, where its money goes unless someone
 * says otherwise, and the one fact it may depend on. Any other tag or condition is the club's own.
 */
export const PRICE_USES = {
  card: { tag: "tessera", condition: "cardType", defaultAccountCode: "4010" },
  cardIssuance: {
    tag: "emissione-tessera",
    condition: "federation",
    defaultAccountCode: "5030",
    payableAccountCode: ACCOUNT.payablesFederations,
  },
  course: { tag: "corso", defaultAccountCode: "4030", capability: "courses" },
  // Sold to non-members too, who are commercial customers: that income has an account of its own.
  outing: {
    tag: "uscita",
    condition: "headcount",
    defaultAccountCode: "4030",
    commercialAccountCode: "4110",
    capability: "fleet",
  },
  parking: {
    tag: "parcheggio",
    defaultAccountCode: ACCOUNT.otherIncome,
    capability: "fleet",
  },
  rental: {
    tag: "noleggio",
    condition: "role",
    defaultAccountCode: "4040",
    commercialAccountCode: "4110",
    capability: "fleet",
  },
  reimbursement: {
    tag: "rimborso-uscita",
    defaultAccountCode: "5010",
    payableAccountCode: ACCOUNT.payablesInstructors,
    capability: "fleet",
  },
} as const satisfies Record<
  string,
  {
    tag: string;
    condition?: "cardType" | "federation" | "headcount" | "role";
    defaultAccountCode: string;
    payableAccountCode?: string;
    commercialAccountCode?: string;
    capability?: Capability;
  }
>;

/** In force on `date`: started, and not retired yet (`retiredOn` is the first day it no longer is). */
export const inForce = (price: { validFrom: string; retiredOn: string | null }, date: string) =>
  price.validFrom <= date && (price.retiredOn === null || date < price.retiredOn);

type Offer = { code: string; validFrom: string; tags: readonly string[]; conditions: Record<string, string> };

/** Whether every condition of a price holds for `facts`. */
const fits = (offer: Offer, facts: Record<string, string> = {}) => {
  const known = new Map(Object.entries(facts));
  return Object.entries(offer.conditions).every(([name, value]) => known.get(name) === value);
};

/**
 * The price of `tag` an operation gets, among those in force whose conditions all hold for
 * `facts`: the one `code` picks, or else the most specific (most conditions, then the latest
 * start). `undefined` when none fits, or two fit equally well.
 */
export function choosePrice<T extends Offer>(
  offers: readonly T[],
  wanted: { tag: string; facts?: Record<string, string>; code?: string | undefined },
): T | undefined {
  const fitting = offers.filter((offer) => offer.tags.includes(wanted.tag) && fits(offer, wanted.facts));
  if (wanted.code !== undefined) return fitting.find((offer) => offer.code === wanted.code);
  const [best, next] = fitting
    .map((offer) => ({ offer, specificity: Object.keys(offer.conditions).length }))
    .sort((a, b) => b.specificity - a.specificity || b.offer.validFrom.localeCompare(a.offer.validFrom));
  if (next && next.specificity === best?.specificity && next.offer.validFrom === best.offer.validFrom) return undefined;
  return best?.offer;
}

/** What a course says about its price. */
type PricedCourse = {
  defaultPriceCode: string | null;
  /** An edition's own amount; a template has none. */
  defaultPriceCents?: number | null | undefined;
  variants: readonly { code: string; priceCode?: string | null | undefined }[];
};

/**
 * What a course costs, before anything agreed with one person: the price linked to the variant, or
 * else the course's own (an amount typed on it, or its linked price). A link is a price's code, so
 * tags play no part. `offers` are the prices in force that day. A link that leads to none of them,
 * or to one whose conditions do not hold, costs nothing known: never quietly another price. Without
 * `facts` conditions are not looked at: a screen does not know yet who enrols.
 */
export function coursePrice<T extends Offer & { grossAmountCents: MoneyCents }>(
  offers: readonly T[],
  course: PricedCourse,
  { variant, facts }: { variant?: string | null | undefined; facts?: Record<string, string> } = {},
) {
  const linked = course.variants.find((row) => row.code === variant)?.priceCode;
  const code = linked ?? course.defaultPriceCode;
  const price = offers.find((offer) => offer.code === code && (!facts || fits(offer, facts)));
  const own = linked ? null : course.defaultPriceCents;
  return { price, amountCents: own ?? price?.grossAmountCents };
}

/** A stored price as the compiler and the form match it. */
export const asOffer = (price: PriceRow) => ({
  ...price,
  tags: parseJson<string[]>(price.tagsJson),
  conditions: parseJson<Record<string, string>>(price.conditionsJson),
});

/**
 * What people see of a price: never its accounts, only who gets a share of it. `partyOf` leaves out
 * the shares that are not the viewer's to see.
 */
export const priceView = (
  price: PriceRow,
  partyOf: (share: PriceShare) => { id: string; displayName: string } | undefined,
) => {
  const { code, name, grossAmountCents, validFrom, retiredOn, tags, conditions } = asOffer(price);
  return {
    code,
    name,
    grossAmountCents,
    validFrom,
    retiredOn,
    tags,
    conditions,
    shares: sharesOf(price).flatMap((share) => {
      const party = partyOf(share);
      return party ? [{ partyId: party.id, name: party.displayName, amountCents: share.amountCents }] : [];
    }),
  };
};

/** `splitsJson` for a price of `gross` cents: its shares, which must be positive and fit within it. */
export function buildSplits(gross: MoneyCents, shares: PriceShare[]): string | null {
  if (!Number.isInteger(gross) || gross <= 0) {
    throw new ValidationError("A price must be positive, and its shares must fit within it");
  }
  if (shares.length === 0) return null;
  if (shares.some(({ amountCents }) => !Number.isInteger(amountCents) || amountCents <= 0)) {
    throw new ValidationError("A price must be positive, and its shares must fit within it");
  }
  if (sum(shares.map(({ amountCents }) => amountCents)) > gross) {
    throw new ValidationError("A price must be positive, and its shares must fit within it");
  }
  return JSON.stringify(shares);
}

const day = z.iso.date();
const name = z.string().trim().min(1).max(120);
const tags = z
  .array(z.string().trim().toLowerCase().min(1).max(40))
  .max(20)
  .transform((list) => [...new Set(list)]);
const conditions = z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(64));
const cents = z.number().int().positive().max(1_000_000_000);
const shareCents = z.number().int().nonnegative().max(1_000_000_000);
const accountCode = z.string().regex(/^\d{4}$/);

export function checkPriceInput(
  value: {
    from?: string | undefined;
    defaultAccountCode?: string | undefined;
    tags?: readonly string[] | undefined;
    replace?: boolean | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (!value.from && !value.defaultAccountCode) {
    ctx.addIssue({
      code: "custom",
      path: ["defaultAccountCode"],
      message: "Choose an account or copy an existing price",
    });
  }
  if (!value.from && (!value.tags || value.tags.length === 0)) {
    ctx.addIssue({ code: "custom", path: ["tags"], message: "Add at least one tag when creating a price" });
  }
  if (value.replace && !value.from) {
    ctx.addIssue({ code: "custom", path: ["replace"], message: "Only a copied price can replace its source" });
  }
}

/** A new price: either cloned from an existing one (`from`) or created from scratch with its account & tags. */
export const priceInput = z
  .object({
    from: z.string().min(1).max(64).optional(),
    defaultAccountCode: accountCode.optional(),
    payableAccountCode: accountCode.nullable().optional(),
    commercialAccountCode: accountCode.nullable().optional(),
    commercialVatRateBps: z.number().int().min(0).max(10_000).optional(),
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
    /** The part owed to a federation or a supplier, by its party id (0 drops that share). */
    shares: z.record(z.string().max(64), shareCents).optional(),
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
    shares: z.record(z.string().max(64), shareCents),
    retiredOn: day.nullable(),
  })
  .partial();
