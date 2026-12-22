import { and, eq } from "drizzle-orm";
import type { Db } from "../index.ts";
import { fltBoats } from "../schema.ts";

type Row = typeof fltBoats.$inferSelect;
type BoatValues = Pick<Row, "code" | "name" | "chartered" | "active"> & { tags: string[] };

const toBoat = ({ id, code, name, chartered, tagsJson, active }: Row) => ({
  id,
  code,
  name,
  chartered,
  tags: JSON.parse(tagsJson) as string[],
  active,
});

/** Tenant-scoped fleet queries. Implements `FleetRepo`. */
export function createFleetRepo(db: Db, organizationId: string) {
  const inTenant = eq(fltBoats.organizationId, organizationId);
  return {
    getBoat: async (boatId: string) =>
      (await db
        .select({ id: fltBoats.id, code: fltBoats.code, name: fltBoats.name })
        .from(fltBoats)
        .where(and(inTenant, eq(fltBoats.id, boatId)))
        .get()) ?? null,

    /** The whole fleet by code, retired boats included. */
    listBoats: async () => (await db.select().from(fltBoats).where(inTenant).orderBy(fltBoats.code)).map(toBoat),

    /** Adds a boat, or changes the one with `id` (`null`: no such id). */
    async saveBoat({ id, tags, ...values }: BoatValues & { id?: string | undefined }) {
      const row = { ...values, tagsJson: JSON.stringify(tags) };
      const saved = id
        ? await db
            .update(fltBoats)
            .set(row)
            .where(and(inTenant, eq(fltBoats.id, id)))
            .returning()
            .get()
        : await db
            .insert(fltBoats)
            .values({ ...row, organizationId })
            .returning()
            .get();
      return saved ? toBoat(saved) : null;
    },
  };
}
