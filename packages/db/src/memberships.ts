import { and, eq, type SQL, sql } from "drizzle-orm";
import { newId } from "./id.ts";
import type { Db } from "./index.ts";
import { dirParties, dirPartyGrants, member, organization, rateLimit, user } from "./schema.ts";

/** `undefined` when the organization does not exist; `role: null` when the user is not a member. */
export function findMembership(db: Db, userId: string, orgSlug: string) {
  return db
    .select({ organizationId: organization.id, role: member.role })
    .from(organization)
    .leftJoin(member, and(eq(member.organizationId, organization.id), eq(member.userId, userId)))
    .where(eq(organization.slug, orgSlug))
    .get();
}

export function findOrganizationBySlug(db: Db, orgSlug: string) {
  return db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, metadata: organization.metadata })
    .from(organization)
    .where(eq(organization.slug, orgSlug))
    .get();
}

/**
 * Sets the given entries of `metadata.bookkeeping` (null removes one, undefined leaves it) and keeps the rest.
 * One statement, so two officers saving different settings at once cannot undo each other. Metadata
 * that is not a JSON object counts as empty, as `parseOrgProfile` reads it.
 */
export function setBookkeepingSettings(
  db: Db,
  organizationId: string,
  settings: { [name in "legalName" | "legalAddress" | "taxCode" | "vatNumber"]?: string | null | undefined } & {
    [name in "bankTransfer" | "legalDocs"]?: Record<string, string> | undefined;
  },
) {
  const objectAt = (json: SQL, path: string) => sql`case when json_type(${json}, ${path}) = 'object' then ${json} end`;
  const metadata = sql`coalesce(${objectAt(sql`case when json_valid(${organization.metadata}) then ${organization.metadata} end`, "$")}, '{}')`;
  const bookkeeping = sql`case when json_type(${metadata}, '$.bookkeeping') = 'object' then json_extract(${metadata}, '$.bookkeeping') else '{}' end`;
  return db
    .update(organization)
    .set({
      metadata: sql`json_set(${metadata}, '$.bookkeeping', json_patch(${bookkeeping}, ${JSON.stringify(settings)}))`,
    })
    .where(eq(organization.id, organizationId));
}

/**
 * Counts a hit on `key` and says how many there were in the current window. One statement, so
 * requests that arrive together are all counted. Shares Better Auth's table under its own keys:
 * `lastRequest` holds the end of the window, so its clean-up only removes windows that are over.
 */
export async function countHit(db: Db, key: string, windowMs: number, now = Date.now()) {
  const open = sql`${rateLimit.lastRequest} > ${now}`;
  const row = await db
    .insert(rateLimit)
    .values({ id: newId("rtl"), key, count: 1, lastRequest: now + windowMs })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${open} then ${rateLimit.count} + 1 else 1 end`,
        lastRequest: sql`case when ${open} then ${rateLimit.lastRequest} else ${now + windowMs} end`,
      },
    })
    .returning({ count: rateLimit.count })
    .get();
  return row.count;
}

/**
 * The people a login acts for in the personal area: the person it is, then those shared with it,
 * by name. In one organization, or in all of the login's.
 */
export async function listPeople(db: Db, userId: string, organizationId?: string) {
  const mine = and(eq(member.userId, userId), organizationId ? eq(member.organizationId, organizationId) : undefined);
  const columns = { organizationId: member.organizationId, id: dirParties.id, displayName: dirParties.displayName };
  const [own, granted] = await Promise.all([
    db
      .select(columns)
      .from(member)
      .innerJoin(
        dirParties,
        and(eq(dirParties.organizationId, member.organizationId), eq(dirParties.userId, member.userId)),
      )
      .where(mine),
    db
      .select(columns)
      .from(member)
      .innerJoin(
        dirPartyGrants,
        and(eq(dirPartyGrants.organizationId, member.organizationId), eq(dirPartyGrants.memberId, member.id)),
      )
      .innerJoin(dirParties, eq(dirParties.id, dirPartyGrants.partyId))
      .where(mine)
      .orderBy(dirParties.displayName, dirParties.id),
  ]);
  return [
    ...own.map((person) => ({ ...person, self: true })),
    ...granted
      .filter(({ id }) => !own.some((person) => person.id === id))
      .map((person) => ({ ...person, self: false })),
  ];
}

export async function listOrganizations(db: Db, userId: string) {
  const [organizations, people] = await Promise.all([
    db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        role: member.role,
        metadata: organization.metadata,
      })
      .from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .where(eq(member.userId, userId))
      .orderBy(member.createdAt),
    listPeople(db, userId),
  ]);
  return organizations.map((row) => ({
    ...row,
    people: people.flatMap(({ organizationId, ...person }) => (organizationId === row.id ? [person] : [])),
  }));
}

/** Removes an organization and, by cascade, everything that is its own. */
export function deleteOrganization(db: Db, organizationId: string) {
  return db.delete(organization).where(eq(organization.id, organizationId));
}

/** The language a user chose (`user.locale`); `undefined` when nobody has that email yet. */
export function findUserLocale(db: Db, email: string) {
  return db.select({ locale: user.locale }).from(user).where(eq(user.email, email)).get();
}

export function updateUserLocale(db: Db, userId: string, locale: string) {
  return db.update(user).set({ locale }).where(eq(user.id, userId));
}
