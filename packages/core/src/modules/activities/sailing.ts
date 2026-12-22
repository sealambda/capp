import type { ActivityModule } from "../types.ts";

/** Sailing activity module: boats, outings, rentals and deposits. */
export const SAILING_MODULE: ActivityModule = {
  id: "sailing",
  capabilities: ["fleet"],
  defaultSportLabel: "Vela",
};
