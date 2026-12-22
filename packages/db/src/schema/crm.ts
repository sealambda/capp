import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, id, organizationId } from "./columns.ts";
import { dirParties } from "./directory.ts";

// CRM & marketing configuration: org-configurable consent purposes, per-party consent records,
// and saved audience segments for targeting communications.

/** Organization-defined communication & privacy consent purposes (never hardcoded). */
export const crmConsentPurposes = sqliteTable(
  "crm_consent_purposes",
  {
    id: id("cpr"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    channel: text("channel", { enum: ["email", "phone", "media", "other"] })
      .notNull()
      .default("email"),
    showOnJoinForm: integer("show_on_join_form", { mode: "boolean" }).notNull().default(true),
    showInPortal: integer("show_in_portal", { mode: "boolean" }).notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    index("crm_consent_purposes_org_id_idx").on(table.organizationId, table.id),
    uniqueIndex("crm_consent_purposes_org_code_uq").on(table.organizationId, table.code),
  ],
);

/** Current consent state per (party, purpose), with provenance for GDPR accountability. */
export const dirPartyConsents = sqliteTable(
  "dir_party_consents",
  {
    id: id("cns"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    purposeCode: text("purpose_code").notNull(),
    granted: integer("granted", { mode: "boolean" }).notNull(),
    source: text("source", { enum: ["join_form", "portal", "staff", "import"] })
      .notNull()
      .default("staff"),
    noticeVersion: text("notice_version"),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [
    uniqueIndex("dir_party_consents_org_party_purpose_uq").on(table.organizationId, table.partyId, table.purposeCode),
    index("dir_party_consents_org_purpose_granted_idx").on(table.organizationId, table.purposeCode, table.granted),
  ],
);

/** Saved configurable audience segments for CRM targeting and export. */
export const crmSegments = sqliteTable(
  "crm_segments",
  {
    id: id("seg"),
    organizationId: organizationId(),
    name: text("name").notNull(),
    description: text("description"),
    matchMode: text("match_mode", { enum: ["all", "any"] })
      .notNull()
      .default("all"),
    rulesJson: text("rules_json").notNull().default("[]"),
    createdByUserId: text("created_by_user_id").notNull(),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [index("crm_segments_org_id_idx").on(table.organizationId, table.id)],
);
