import { integer, text } from "drizzle-orm/sqlite-core";
import { organization } from "../auth-schema.ts";
import { newId } from "../id.ts";

// Column conventions for tenant-owned tables (see ARCHITECTURE.md): prefixed UUIDv7 text ids,
// unix-ms integer timestamps, and an `organizationId` FK that cascades.
export const id = (prefix: string) =>
  text("id")
    .primaryKey()
    .$defaultFn(() => newId(prefix));

export const organizationId = () =>
  text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });

export const createdAt = () =>
  integer("created_at", { mode: "number" })
    .notNull()
    .$defaultFn(() => Date.now());

/** Row lifecycle for records an operation creates: voiding the operation voids them, never deletes. */
export const recordStatus = () =>
  text("status", { enum: ["active", "voided"] })
    .notNull()
    .default("active");
