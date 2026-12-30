import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { invitation, member, user } from "../auth-schema.ts";
import { createdAt, id, organizationId } from "./columns.ts";

// The address book: people and organizations, who among them can sign in, and their membership
// cards. Boats are in `fleet.ts`, courses in `courses.ts`. The ledger only reads parties through
// the port in `@capp/core`.

export const dirParties = sqliteTable(
  "dir_parties",
  {
    id: id("pty"),
    organizationId: organizationId(),
    /** A party is an accounting counterparty; only some of them (staff, adult members) can sign in. */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    /** Stable handle for well-known counterparties, e.g. a federation code. */
    code: text("code"),
    kind: text("kind", { enum: ["person", "organization"] }).notNull(),
    displayName: text("display_name").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    birthDate: text("birth_date"),
    birthPlace: text("birth_place"),
    birthProvince: text("birth_province"),
    notes: text("notes"),
    /** `member`, `instructor`, `staff`, `customer`, `supplier`, `federation`: a party may hold several. */
    tagsJson: text("tags_json").notNull().default("[]"),
    /** Free-form org-configurable CRM/marketing tags (e.g. `regata`, `patente-oltre`). */
    crmTagsJson: text("crm_tags_json").notNull().default("[]"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    /** The key of the request that added this party, so a retried "add" finds it instead of adding a twin. */
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [
    index("dir_parties_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("dir_parties_organization_id_idempotency_key_uq")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    uniqueIndex("dir_parties_organization_id_user_id_uq")
      .on(table.organizationId, table.userId)
      .where(sql`${table.userId} is not null`),
    uniqueIndex("dir_parties_organization_id_code_uq")
      .on(table.organizationId, table.code)
      .where(sql`${table.code} is not null`),
  ],
);

/**
 * Who, besides the person, acts for them in the personal area: a parent for their children. A
 * person's own login stays on `dir_parties.user_id`. A grant belongs to the login's membership, so
 * it ends when that login leaves the organization, whichever way it leaves.
 */
export const dirPartyGrants = sqliteTable(
  "dir_party_grants",
  {
    id: id("grt"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("dir_party_grants_org_member_party_uq").on(table.organizationId, table.memberId, table.partyId),
    index("dir_party_grants_org_party_idx").on(table.organizationId, table.partyId),
  ],
);

/**
 * Which parties a dashboard invitation was sent for. Accepting it makes the new login that person
 * (`self`), or lets it act for them (`grant`): one invitation can bring a parent several children.
 * Better Auth owns the invitation itself; this row only remembers who it is for.
 */
export const dirPartyInvitations = sqliteTable(
  "dir_party_invitations",
  {
    id: id("piv"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    invitationId: text("invitation_id")
      .notNull()
      .references(() => invitation.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["self", "grant"] })
      .notNull()
      .default("self"),
    createdAt: createdAt(),
  },
  (table) => [
    index("dir_party_invitations_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("dir_party_invitations_org_invitation_party_uq").on(
      table.organizationId,
      table.invitationId,
      table.partyId,
    ),
    index("dir_party_invitations_organization_id_party_id_idx").on(table.organizationId, table.partyId),
  ],
);

export const dirMemberships = sqliteTable(
  "dir_memberships",
  {
    id: id("mem"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id),
    seasonYear: integer("season_year").notNull(),
    /** Open string so each jurisdiction/sport module defines its own card types without schema migrations. */
    cardType: text("card_type").notNull(),
    validFrom: text("valid_from").notNull(),
    validTo: text("valid_to").notNull(),
    graceUntil: text("grace_until").notNull(),
    federationStatus: text("federation_status", { enum: ["not_applicable", "to_issue", "issued"] })
      .notNull()
      .default("not_applicable"),
    externalCardNumber: text("external_card_number"),
    issuedAt: integer("issued_at", { mode: "number" }),
    sourceOperationId: text("source_operation_id"),
    /** The operation that accrued the federation payable when this card was issued. */
    issuanceOperationId: text("issuance_operation_id"),
    status: text("status", { enum: ["pending_payment", "active", "voided"] })
      .notNull()
      .default("active"),
    createdAt: createdAt(),
  },
  (table) => [
    index("dir_memberships_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("dir_memberships_active_season_card_uq")
      .on(table.organizationId, table.partyId, table.seasonYear, table.cardType)
      .where(sql`${table.status} in ('pending_payment', 'active')`),
  ],
);

/** Multiple contact points (emails, phone numbers) belonging to a person or organization. */
export const dirPartyContacts = sqliteTable(
  "dir_party_contacts",
  {
    id: id("cnt"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: ["email", "phone"] }).notNull(),
    value: text("value").notNull(),
    label: text("label").notNull().default("personal"),
    isPreferred: integer("is_preferred", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [
    index("dir_party_contacts_org_party_channel_idx").on(table.organizationId, table.partyId, table.channel),
    index("dir_party_contacts_org_channel_value_idx").on(table.organizationId, table.channel, table.value),
    uniqueIndex("dir_party_contacts_org_party_channel_value_uq").on(
      table.organizationId,
      table.partyId,
      table.channel,
      table.value,
    ),
  ],
);

/** Multiple physical or billing addresses belonging to a person or organization. */
export const dirPartyAddresses = sqliteTable(
  "dir_party_addresses",
  {
    id: id("adr"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("residence"),
    street: text("street").notNull(),
    postalCode: text("postal_code"),
    city: text("city").notNull(),
    province: text("province"),
    country: text("country").notNull().default("IT"),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [index("dir_party_addresses_org_party_idx").on(table.organizationId, table.partyId)],
);

/** Typed identifiers belonging to a person or organization (Codice Fiscale, VAT, ID card, boat licence…). */
export const dirPartyIdentifiers = sqliteTable(
  "dir_party_identifiers",
  {
    id: id("pid"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    issuer: text("issuer"),
    issuedOn: text("issued_on"),
    expiresOn: text("expires_on"),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [
    index("dir_party_identifiers_org_party_idx").on(table.organizationId, table.partyId),
    index("dir_party_identifiers_org_kind_value_idx").on(table.organizationId, table.kind, table.value),
    uniqueIndex("dir_party_identifiers_org_cf_uq")
      .on(table.organizationId, table.value)
      .where(sql`${table.kind} = 'codice_fiscale'`),
  ],
);

/** Annual instructor compliance tracking (status flags only; document generation comes later). */
export const dirInstructorCompliance = sqliteTable(
  "dir_instructor_compliance",
  {
    id: id("inc"),
    organizationId: organizationId(),
    partyId: text("party_id")
      .notNull()
      .references(() => dirParties.id, { onDelete: "cascade" }),
    seasonYear: integer("season_year").notNull(),
    rasdRegistered: integer("rasd_registered", { mode: "boolean" }).notNull().default(false),
    rasdRegisteredAt: integer("rasd_registered_at", { mode: "number" }),
    collaborationAgreementStatus: text("collaboration_agreement_status", {
      enum: ["missing", "pending_signature", "signed"],
    })
      .notNull()
      .default("missing"),
    collaborationAgreementSignedAt: integer("collaboration_agreement_signed_at", { mode: "number" }),
    trainingCardStatus: text("training_card_status", { enum: ["not_due", "to_issue", "issued"] })
      .notNull()
      .default("to_issue"),
    trainingCardMembershipId: text("training_card_membership_id").references(() => dirMemberships.id, {
      onDelete: "set null",
    }),
    compensationDeclarationStatus: text("compensation_declaration_status", { enum: ["missing", "received"] })
      .notNull()
      .default("missing"),
    notes: text("notes"),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now())
      .$onUpdate(() => Date.now()),
  },
  (table) => [
    index("dir_instructor_compliance_organization_id_id_idx").on(table.organizationId, table.id),
    uniqueIndex("dir_instructor_compliance_org_party_year_uq").on(
      table.organizationId,
      table.partyId,
      table.seasonYear,
    ),
  ],
);
