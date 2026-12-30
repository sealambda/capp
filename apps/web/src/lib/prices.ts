import { PRICE_USES } from "@capp/api/schemas";
import { today } from "~/components/bookkeeping.tsx";
import type { Price } from "~/lib/courses.ts";

export type PriceUse = keyof typeof PRICE_USES;

export const priceUse = (use: string): { tag: string; condition?: "cardType" | "federation" | "headcount" | "role" } =>
  PRICE_USES[use as PriceUse] ?? { tag: use };

/** What a price is for, by its tag; `undefined` for one only the club knows the use of. */
export const useOf = (price: Pick<Price, "tags">) =>
  (Object.keys(PRICE_USES) as PriceUse[]).find((use) => price.tags.includes(PRICE_USES[use].tag));

/** The uses that make sense for a club with these activities. */
export const usesOf = (capabilities: readonly string[]) =>
  (Object.keys(PRICE_USES) as PriceUse[]).filter((use) => {
    const wanted = PRICE_USES[use];
    return !("capability" in wanted) || capabilities.includes(wanted.capability);
  });

export const isRetired = (price: Price) => price.retiredOn !== null && price.retiredOn <= today();
