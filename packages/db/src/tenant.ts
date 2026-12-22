import { eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import { organization } from "./schema.ts";
import { createApiKeyRepo } from "./tenant/api-keys.ts";
import { createBookkeepingRepo } from "./tenant/bookkeeping.ts";
import { createCoursesRepo } from "./tenant/courses.ts";
import { createCrmRepo } from "./tenant/crm.ts";
import { createDirectoryRepo } from "./tenant/directory.ts";
import { createFleetRepo } from "./tenant/fleet.ts";
import { createMembershipRepo } from "./tenant/membership.ts";

/**
 * The only way feature services reach tenant-owned tables. Every statement is pinned to
 * `organizationId`, so a service cannot read or write another organization's rows.
 */
export function createTenantDb(db: Db, organizationId: string) {
  return {
    organizationId,
    /** The tenant's own row: its name and the free-form `metadata` JSON Better Auth stores. */
    organization: () =>
      db
        .select({ name: organization.name, metadata: organization.metadata })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .get(),
    directory: createDirectoryRepo(db, organizationId),
    crm: createCrmRepo(db, organizationId),
    membership: createMembershipRepo(db, organizationId),
    apiKeys: createApiKeyRepo(db, organizationId),
    fleet: createFleetRepo(db, organizationId),
    courses: createCoursesRepo(db, organizationId),
    bookkeeping: createBookkeepingRepo(db, organizationId),
  };
}

export type TenantDb = ReturnType<typeof createTenantDb>;
