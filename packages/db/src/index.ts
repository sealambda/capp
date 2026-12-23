import type { BatchItem } from "drizzle-orm/batch";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "./schema.ts";

/**
 * Any async SQLite Drizzle database with `batch`: D1 today, libSQL when self-hosting. `batch` runs
 * its statements as one transaction — the only atomic write D1 offers (no interactive transactions).
 */
export type Db = BaseSQLiteDatabase<"async", unknown, typeof schema> & {
  batch(statements: readonly [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]): Promise<unknown>;
};

export { newId } from "./id.ts";
export {
  countHit,
  deleteOrganization,
  findMembership,
  findOrganizationBySlug,
  findUserLocale,
  listOrganizations,
  setBookkeepingSetting,
  updateUserLocale,
} from "./memberships.ts";
export { seedOrganization } from "./seed/index.ts";
export { itAsdCardTypes } from "./seed/it-asd.ts";
export { chartOfAccounts, patenteVariants, prices2026 } from "./seed/sailing-club.ts";
export { findActiveApiKeyByHash, touchApiKey } from "./tenant/api-keys.ts";
export { linkInvitedParty } from "./tenant/directory.ts";
export { createTenantDb, type TenantDb } from "./tenant.ts";
export { schema };
