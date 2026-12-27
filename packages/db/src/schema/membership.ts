import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { bkOperations } from "./bookkeeping.ts";
import { createdAt, id, organizationId } from "./columns.ts";
import { dirParties } from "./directory.ts";

// Membership lifecycle tables: membership-specific intake records, org-configurable card
// rules, medical certificates (GDPR Art. 9), public/API membership requests, and scoped API keys.

/** 1:1 membership-specific intake & statutory record (kept separate from person identity & contacts). */
export const memMemberRecords = sqliteTable(
  "mem_member_records",
  {
    partyId: text("party_id")
      .primaryKey()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    organizationId: organizationId(),
    guardianName: text("guardian_name"),
    initiative: text("initiative"),
    statuteAcceptedAt: integer("statute_accepted_at", { mode: "number" }),
    privacyNoticeVersion: text("privacy_notice_version"),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [index("mem_member_records_organization_id_party_id_idx").on(table.organizationId, table.partyId)],
);

/** Per-organization membership card rules (club base fee vs passthrough federation cards). */
export const memCardTypes = sqliteTable(
  "mem_card_types",
  {
    id: id("crd"),
    organizationId: organizationId(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    isBase: integer("is_base", { mode: "boolean" }).notNull().default(false),
    requiresMedicalCert: integer("requires_medical_cert", { mode: "boolean" }).notNull().default(false),
    /** Offered when joining and renewing online; off for a card only the staff assign (an instructor's). */
    requestable: integer("requestable", { mode: "boolean" }).notNull().default(true),
    federationPartyCode: text("federation_party_code"),
    periodEndMonth: integer("period_end_month").notNull(),
    periodEndDay: integer("period_end_day").notNull(),
    graceDays: integer("grace_days").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    index("mem_card_types_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("mem_card_types_organization_id_code_uq").on(table.organizationId, table.code),
  ],
);

/** Sports medical certificates: from when to when, not the document (GDPR Art. 9: only officers and the member see them). */
export const memMedicalCertificates = sqliteTable(
  "mem_medical_certificates",
  {
    id: id("med"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["non_agonistico", "agonistico"] })
      .notNull()
      .default("non_agonistico"),
    /** Unknown when only the last day was given, as a club's own list often has it. */
    issuedOn: text("issued_on"),
    expiresOn: text("expires_on").notNull(),
    /** Only certificates sent before capp kept dates alone have a file. */
    fileStorageKey: text("file_storage_key"),
    fileName: text("file_name"),
    fileMimeType: text("file_mime_type"),
    status: text("status", { enum: ["pending_review", "approved", "rejected"] })
      .notNull()
      .default("pending_review"),
    reviewedByUserId: text("reviewed_by_user_id"),
    reviewedAt: integer("reviewed_at", { mode: "number" }),
    rejectionReason: text("rejection_reason"),
    createdAt: createdAt(),
  },
  (table) => [
    index("mem_medical_certificates_org_party_status_idx").on(table.organizationId, table.partyId, table.status),
    index("mem_medical_certificates_org_status_created_idx").on(table.organizationId, table.status, table.createdAt),
  ],
);

/** Unapproved intake buffer for new membership sign-ups (and optional renewals/add-ons). */
export const memRequests = sqliteTable(
  "mem_requests",
  {
    id: id("mrq"),
    organizationId: organizationId(),
    kind: text("kind", { enum: ["join", "renewal", "card_addon"] }).notNull(),
    status: text("status", { enum: ["submitted", "approved", "rejected", "cancelled"] })
      .notNull()
      .default("submitted"),
    partyId: text("party_id").references(() => dirParties.id, { onDelete: "set null" }),
    matchedPartyId: text("matched_party_id").references(() => dirParties.id, { onDelete: "set null" }),
    matchReason: text("match_reason", { enum: ["email", "tax_code"] }),
    seasonYear: integer("season_year").notNull(),
    requestedCardsJson: text("requested_cards_json").notNull(),
    applicantPayloadJson: text("applicant_payload_json").notNull(),
    signedPdfStorageKey: text("signed_pdf_storage_key"),
    medicalCertStorageKey: text("medical_cert_storage_key"),
    medicalCertFileName: text("medical_cert_file_name"),
    medicalCertMimeType: text("medical_cert_mime_type"),
    medicalCertIssuedOn: text("medical_cert_issued_on"),
    medicalCertKind: text("medical_cert_kind", { enum: ["non_agonistico", "agonistico"] }),
    paymentMethodHint: text("payment_method_hint", { enum: ["bank_transfer", "cash"] })
      .notNull()
      .default("bank_transfer"),
    operationId: text("operation_id").references(() => bkOperations.id, { onDelete: "set null" }),
    reviewedByUserId: text("reviewed_by_user_id"),
    reviewedAt: integer("reviewed_at", { mode: "number" }),
    rejectionReason: text("rejection_reason"),
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
  },
  (table) => [
    index("mem_requests_org_status_created_idx").on(table.organizationId, table.status, table.createdAt),
    uniqueIndex("mem_requests_org_idempotency_key_uq")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    // Deleting an operation looks its request up by this alone (foreign key).
    index("mem_requests_operation_id_idx").on(table.operationId),
  ],
);

/** Scoped organization API keys for private server-to-server integrations (e.g. website join proxy). */
export const orgApiKeys = sqliteTable(
  "org_api_keys",
  {
    id: id("key"),
    organizationId: organizationId(),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopesJson: text("scopes_json").notNull().default("[]"),
    createdByUserId: text("created_by_user_id").notNull(),
    lastUsedAt: integer("last_used_at", { mode: "number" }),
    revokedAt: integer("revoked_at", { mode: "number" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("org_api_keys_key_hash_uq").on(table.keyHash),
    index("org_api_keys_org_revoked_idx").on(table.organizationId, table.revokedAt),
  ],
);
