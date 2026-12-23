import { coursePrices2026, patenteSampleVariants } from "./courses.ts";
import { itAsdAccounts, itSailingCardPrices2026, itSailingCardTypes } from "./it-asd.ts";
import { sailingPrices2026 } from "./sailing.ts";

// Sailing club fixture preset: Italian ASD jurisdiction + sailing + courses starter pack.
export const chartOfAccounts = itAsdAccounts;
export const prices2026 = [...itSailingCardPrices2026, ...coursePrices2026, ...sailingPrices2026];
export const sailingCardTypes = itSailingCardTypes;
export const patenteVariants = patenteSampleVariants;
