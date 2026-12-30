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
    /** Outings that enrolling pays for in advance (legacy sum kept synced with `outingGrantsJson`). */
    includedOutings: integer("included_outings").notNull().default(0),
    /** Typed outing credit bundles granted on enrolment: `{ bucket, count, faceValueCents }[]`. */
    outingGrantsJson: text("outing_grants_json").notNull().default("[]"),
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
    /** `course` for standard courses; `project` for school groups, cruises or custom commercial events. */
    kind: text("kind", { enum: ["course", "project"] })
      .notNull()
      .default("course"),
    /** Optional beneficiary (school, company) for projects and group events. */
    beneficiaryPartyId: text("beneficiary_party_id").references(() => dirParties.id, { onDelete: "set null" }),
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
    /** Operation (e.g. a full refund) that revoked this enrolment, so voiding that refund restores it. */
    revokedByOperationId: text("revoked_by_operation_id"),
    status: recordStatus(),
    createdAt: createdAt(),
  },
  (table) => [
    index("crs_enrollments_organization_id_id_idx").on(table.organizationId, table.id),
    index("crs_enrollments_organization_id_course_id_idx").on(table.organizationId, table.courseId),
  ],
);

/**
 * Outings paid for in advance, counted and never valued: a course adds some (`quantity` 4), an outing
 * takes one (-1). What someone has left is the sum of their active rows.
 */
export const crsOutingCredits = sqliteTable(
  "crs_outing_credits",
  {
    id: id("ocr"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id),
    /** The course that granted them; none on an outing's own row. */
    courseId: text("course_id").references(() => crsCourses.id),
    /** Enrolment that granted this bucket, when linked to a specific course purchase. */
    enrollmentId: text("enrollment_id").references(() => crsEnrollments.id, { onDelete: "set null" }),
    /** Credit bucket label (e.g. `nytec`, `clochard`, `vela`, `generic`). */
    bucket: text("bucket").notNull().default("generic"),
    /** Optional face value in cents per outing when converting used credits to a monetary charge. */
    unitValueCents: integer("unit_value_cents"),
    /**
     * `grant`: added by course purchase; `use`: taken by an outing; `revoke`: removed by refund or switch.
     * `charge`: used ones charged for instead; they are counted here, but were already gone from what is left.
     */
    kind: text("kind", { enum: ["grant", "use", "revoke", "charge"] })
      .notNull()
      .default("grant"),
    quantity: integer("quantity").notNull(),
    sourceOperationId: text("source_operation_id"),
    status: recordStatus(),
    createdAt: createdAt(),
  },
  (table) => [
    index("crs_outing_credits_organization_id_id_idx").on(table.organizationId, table.id),
    index("crs_outing_credits_organization_id_party_id_idx").on(table.organizationId, table.partyId),
    index("crs_outing_credits_org_party_bucket_idx").on(table.organizationId, table.partyId, table.bucket),
  ],
);
