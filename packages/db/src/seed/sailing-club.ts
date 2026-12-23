import { coursePrices2026, patenteSampleVariants } from "./courses.ts";
import { itAsdAccounts, itAsdPrices2026 } from "./it-asd.ts";
import { sailingPrices2026 } from "./sailing.ts";

// Sailing club preset: Italian ASD jurisdiction + sailing + courses modules.
export const chartOfAccounts = itAsdAccounts;
export const prices2026 = [...itAsdPrices2026, ...coursePrices2026, ...sailingPrices2026];
export const patenteVariants = patenteSampleVariants;
