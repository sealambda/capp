import { drizzle } from "drizzle-orm/d1";
import type { Db } from "./index.ts";
import * as schema from "./schema.ts";

/** Cloudflare D1 driver. The only D1-specific code in the package; swap it to self-host. */
export const createDb = (d1: Parameters<typeof drizzle>[0]): Db => drizzle(d1, { schema });
