import type { bkAccounts, bkPrices } from "../schema.ts";

export type SeedAccount = Omit<typeof bkAccounts.$inferInsert, "id" | "organizationId">;

export type SeedPrice = Omit<
  typeof bkPrices.$inferInsert,
  "id" | "organizationId" | "validFrom" | "tagsJson" | "conditionsJson" | "splitsJson"
> & {
  tags: string[];
  conditions?: Record<string, string>;
  splits?: { accountCode: string; partyCode?: string; amountCents: number }[];
};
