import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, id, organizationId, recordStatus } from "./columns.ts";
import { dirParties } from "./directory.ts";

// Course templates (the catalog of what the school offers) and course instances/editions (a
// specific run with a start date, optional price override, and enrolled participants). The ledger
// tags postings with a course instance and reads its name through a port in `@capp/core`.

export const crsCourseTemplates = sqliteTable(
  "crs_course_templates",
  {
    id: id("ctp"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    // shortcut: nothing reads `price_tag` and `pricing_tiers_json` any more, drop both columns in a
    // migration once no deployed version selects them.
    priceTag: text("price_tag").notNull().default("corso"),
    defaultPriceCode: text("default_price_code"),
    defaultAccountCode: text("default_account_code").notNull(),
    variantsJson: text("variants_json").notNull().default("[]"),
    pricingTiersJson: text("pricing_tiers_json").notNull().default("[]"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    index("crs_course_templates_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("crs_course_templates_organization_id_code_uq").on(table.organizationId, table.code),
  ],
);

export const crsCourses = sqliteTable(
  "crs_courses",
  {
    id: id("crs"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    startDate: text("start_date"),
    templateId: text("template_id").references(() => crsCourseTemplates.id, { onDelete: "set null" }),
    defaultPriceCode: text("default_price_code"),
    defaultPriceCents: integer("default_price_cents"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    index("crs_courses_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("crs_courses_organization_id_code_uq").on(table.organizationId, table.code),
    index("crs_courses_organization_id_template_id_idx").on(table.organizationId, table.templateId),
  ],
);

export const crsEnrollments = sqliteTable(
  "crs_enrollments",
  {
    id: id("enr"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id),
    courseId: text("course_id")
      .notNull()
      .references(() => crsCourses.id),
    variant: text("variant"),
    priceCents: integer("price_cents"),
    sourceOperationId: text("source_operation_id"),
    status: recordStatus(),
    createdAt: createdAt(),
  },
  (table) => [
    index("crs_enrollments_organization_id_id_idx").on(table.organizationId, table.id),
    index("crs_enrollments_organization_id_course_id_idx").on(table.organizationId, table.courseId),
  ],
);
