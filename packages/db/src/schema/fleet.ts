import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, id, organizationId, recordStatus } from "./columns.ts";
import { crsCourses } from "./courses.ts";
import { dirParties } from "./directory.ts";

// The fleet: the boats and the log of their outings. The ledger tags postings with a boat and
// reads its name through a port in `@capp/core`; no rule anywhere depends on what a boat is.

export const fltBoats = sqliteTable(
  "flt_boats",
  {
    id: id("bot"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    /** Not the school's own: it pays the owner to use it. The one distinction kept as a column. */
    chartered: integer("chartered", { mode: "boolean" }).notNull().default(false),
    /** Free labels (e.g. `"training"`, `"cruising"`, `"J24"`) for people to read and filter by. */
    tagsJson: text("tags_json").notNull().default("[]"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    index("flt_boats_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("flt_boats_organization_id_code_uq").on(table.organizationId, table.code),
  ],
);

export const fltBoatLogs = sqliteTable(
  "flt_boat_logs",
  {
    id: id("log"),
    organizationId: organizationId(),
    boatId: text("boat_id")
      .notNull()
      .references(() => fltBoats.id),
    date: text("date").notNull(),
    instructorPartyId: text("instructor_party_id")
      .notNull()
      .references(() => dirParties.id),
    activityType: text("activity_type", { enum: ["course", "maintenance", "project", "charter"] })
      .notNull()
      .default("course"),
    courseId: text("course_id").references(() => crsCourses.id, { onDelete: "set null" }),
    participantPartyIdsJson: text("participant_party_ids_json").notNull().default("[]"),
    parkedPartyIdsJson: text("parked_party_ids_json").notNull().default("[]"),
    notes: text("notes").notNull().default(""),
    sourceOperationId: text("source_operation_id"),
    status: recordStatus(),
    createdAt: createdAt(),
  },
  (table) => [
    index("flt_boat_logs_organization_id_id_idx").on(table.organizationId, table.id),
    index("flt_boat_logs_organization_id_boat_id_date_idx").on(table.organizationId, table.boatId, table.date),
  ],
);
