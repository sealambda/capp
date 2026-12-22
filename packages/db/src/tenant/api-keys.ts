import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../index.ts";
import { orgApiKeys, organization } from "../schema.ts";

const toRow = (row: typeof orgApiKeys.$inferSelect) => ({
  id: row.id,
  organizationId: row.organizationId,
  name: row.name,
  keyPrefix: row.keyPrefix,
  keyHash: row.keyHash,
  scopes: JSON.parse(row.scopesJson) as string[],
  createdByUserId: row.createdByUserId,
  lastUsedAt: row.lastUsedAt,
  revokedAt: row.revokedAt,
  createdAt: row.createdAt,
});

export function createApiKeyRepo(db: Db, organizationId: string) {
  return {
    async list() {
      const rows = await db
        .select()
        .from(orgApiKeys)
        .where(eq(orgApiKeys.organizationId, organizationId))
        .orderBy(desc(orgApiKeys.createdAt));
      return rows.map(toRow);
    },

    async insert(values: {
      id: string;
      organizationId: string;
      name: string;
      keyPrefix: string;
      keyHash: string;
      scopes: string[];
      createdByUserId: string;
    }) {
      const row = await db
        .insert(orgApiKeys)
        .values({
          id: values.id,
          organizationId,
          name: values.name,
          keyPrefix: values.keyPrefix,
          keyHash: values.keyHash,
          scopesJson: JSON.stringify(values.scopes),
          createdByUserId: values.createdByUserId,
        })
        .returning()
        .get();
      return toRow(row);
    },

    async revoke(id: string, revokedAt: number) {
      const updated = await db
        .update(orgApiKeys)
        .set({ revokedAt })
        .where(and(eq(orgApiKeys.organizationId, organizationId), eq(orgApiKeys.id, id), isNull(orgApiKeys.revokedAt)))
        .returning({ id: orgApiKeys.id })
        .get();
      return updated !== undefined;
    },
  };
}

/** Looks up an active (non-revoked) API key matching `keyHash` and `orgSlug`. */
export async function findActiveApiKeyByHash(db: Db, keyHash: string, orgSlug: string) {
  const row = await db
    .select({ apiKey: orgApiKeys, orgSlug: organization.slug })
    .from(orgApiKeys)
    .innerJoin(organization, eq(organization.id, orgApiKeys.organizationId))
    .where(and(eq(orgApiKeys.keyHash, keyHash), eq(organization.slug, orgSlug), isNull(orgApiKeys.revokedAt)))
    .get();
  return row ? toRow(row.apiKey) : null;
}

export function touchApiKey(db: Db, keyId: string, usedAt: number) {
  return db.update(orgApiKeys).set({ lastUsedAt: usedAt }).where(eq(orgApiKeys.id, keyId));
}
