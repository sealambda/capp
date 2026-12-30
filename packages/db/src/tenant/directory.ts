import { and, desc, eq, gt, inArray, isNull, like, lte, ne, or, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { newId } from "../id.ts";
import type { Db } from "../index.ts";
import { listPeople } from "../memberships.ts";
import {
  dirInstructorCompliance,
  dirMemberships,
  dirParties,
  dirPartyAddresses,
  dirPartyConsents,
  dirPartyContacts,
  dirPartyGrants,
  dirPartyIdentifiers,
  dirPartyInvitations,
  invitation,
  member,
  memMedicalCertificates,
  memMemberRecords,
  memRequests,
  user,
} from "../schema.ts";

type Party = typeof dirParties.$inferSelect;
type PartyIdentity = Pick<
  Party,
  "code" | "kind" | "displayName" | "firstName" | "lastName" | "birthDate" | "birthPlace" | "birthProvince" | "notes"
>;
type PartyProjectionInputs = {
  email?: string | null | undefined;
  phone?: string | null | undefined;
  taxCode?: string | null | undefined;
  vatNumber?: string | null | undefined;
};
type PartyValues = Pick<PartyIdentity, "kind" | "displayName" | "notes"> & {
  code?: string | null | undefined;
  firstName?: string | null | undefined;
  lastName?: string | null | undefined;
  birthDate?: string | null | undefined;
  birthPlace?: string | null | undefined;
  birthProvince?: string | null | undefined;
  tags: string[];
  crmTags?: string[] | undefined;
  userId: string | null;
  idempotencyKey: string;
} & PartyProjectionInputs;

/** Structurally `PersonImport` in `@capp/core`, which decides it; this module only writes it. */
type PersonImport = {
  partyId: string;
  isNew: boolean;
  party: Pick<Party, "displayName"> & Partial<PartyIdentity> & { tags?: string[] };
  email: string | null;
  phone: string | null;
  address: Pick<
    typeof dirPartyAddresses.$inferSelect,
    "street" | "postalCode" | "city" | "province" | "country"
  > | null;
  identifiers: Omit<
    typeof dirPartyIdentifiers.$inferSelect,
    "organizationId" | "partyId" | "createdAt" | "updatedAt"
  >[];
  cards: Omit<
    typeof dirMemberships.$inferSelect,
    "organizationId" | "partyId" | "createdAt" | "issuedAt" | "sourceOperationId" | "issuanceOperationId" | "status"
  >[];
  certificate: Pick<typeof memMedicalCertificates.$inferSelect, "id" | "kind" | "issuedOn" | "expiresOn"> | null;
  guardianName: string | null;
};

type PartyWithProjections = {
  party: Party;
  taxCode: string | null;
  vatNumber: string | null;
  email: string | null;
  phone: string | null;
};

/** Tenant-scoped SQLite scalar subqueries for preferred contact and primary identifier. */
export const primaryContactSql = (organizationId: string, channel: "email" | "phone") =>
  sql<
    string | null
  >`(select c.value from dir_party_contacts c where c.organization_id = ${organizationId} and c.party_id = dir_parties.id and c.channel = ${channel} order by c.is_preferred desc, c.created_at asc limit 1)`;

export const primaryIdentifierSql = (organizationId: string, kind: "codice_fiscale" | "vat_number") =>
  sql<
    string | null
  >`(select i.value from dir_party_identifiers i where i.organization_id = ${organizationId} and i.party_id = dir_parties.id and i.kind = ${kind} order by i.is_primary desc, i.created_at asc limit 1)`;

const birthYearOf = (birthDate: string | null): number | null => {
  if (!birthDate || birthDate.length < 4) return null;
  const year = Number(birthDate.slice(0, 4));
  return Number.isFinite(year) && year >= 1900 && year <= 2100 ? year : null;
};

const toRef = ({ party, taxCode }: Pick<PartyWithProjections, "party" | "taxCode">) => ({
  id: party.id,
  userId: party.userId,
  code: party.code,
  kind: party.kind,
  displayName: party.displayName,
  taxCode: taxCode ?? null,
  birthYear: birthYearOf(party.birthDate),
  tags: JSON.parse(party.tagsJson) as string[],
});

/** A party with its identity, preferred contact details, primary identifiers, and status. */
const toDetails = (row: PartyWithProjections, loginEmail: string | null = null) => ({
  ...toRef(row),
  code: row.party.code,
  firstName: row.party.firstName,
  lastName: row.party.lastName,
  birthDate: row.party.birthDate,
  birthPlace: row.party.birthPlace,
  birthProvince: row.party.birthProvince,
  email: row.email ?? null,
  phone: row.phone ?? null,
  vatNumber: row.vatNumber ?? null,
  notes: row.party.notes,
  crmTags: JSON.parse(row.party.crmTagsJson) as string[],
  loginEmail,
  active: row.party.active,
});

/**
 * Accepting a dashboard invitation sent from the directory links the new login to its party, and
 * lets it act for the parties the invitation was to share. Runs inside Better Auth's acceptance, after the member exists: it never throws, so a party that
 * can no longer be linked (deleted, linked meanwhile, the login already linked elsewhere) only
 * loses the link, not the acceptance.
 */
export async function linkInvitedParty(
  db: Db,
  accepted: { organizationId: string; invitationId: string; userId: string },
) {
  try {
    const { organizationId, invitationId, userId } = accepted;
    const inTenant = eq(dirPartyInvitations.organizationId, organizationId);
    const ofInvitation = and(inTenant, eq(dirPartyInvitations.invitationId, invitationId));
    const [links, alreadyLinked, login] = await Promise.all([
      db
        .select({ partyId: dirPartyInvitations.partyId, kind: dirPartyInvitations.kind })
        .from(dirPartyInvitations)
        .where(ofInvitation),
      db
        .select({ id: dirParties.id })
        .from(dirParties)
        .where(and(eq(dirParties.organizationId, organizationId), eq(dirParties.userId, userId))),
      db
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId))),
    ]);
    const memberId = login[0]?.id;
    const writes: BatchItem<"sqlite">[] = links.flatMap(({ partyId, kind }): BatchItem<"sqlite">[] => {
      if (kind === "grant") {
        return memberId
          ? [db.insert(dirPartyGrants).values({ organizationId, partyId, memberId }).onConflictDoNothing()]
          : [];
      }
      // Any other invitation this person was sent to sign in with is spent too.
      const forget = db
        .delete(dirPartyInvitations)
        .where(and(inTenant, eq(dirPartyInvitations.partyId, partyId), eq(dirPartyInvitations.kind, "self")));
      if (alreadyLinked.length > 0) return [forget];
      return [
        db
          .update(dirParties)
          .set({ userId, updatedAt: Date.now() })
          .where(
            and(eq(dirParties.organizationId, organizationId), eq(dirParties.id, partyId), isNull(dirParties.userId)),
          ),
        forget,
      ];
    });
    await db.batch([db.delete(dirPartyInvitations).where(ofInvitation), ...writes]);
  } catch (error) {
    // Not the error's own message: a failed query's ends with the values it was sent.
    const cause = error instanceof Error ? (error.cause ?? error) : error;
    console.error("Linking an accepted invitation to its party failed", String(cause).split("\nparams: ")[0]);
  }
}

/** Not answered yet and not expired. */
const stillPending = () => and(eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()));

/** `text` appears in `column`, ASCII case folded. Not `like`: D1 refuses a pattern over 50 bytes. */
export const contains = (column: AnySQLiteColumn | SQL, text: string) =>
  sql`instr(lower(${column}), lower(${text})) > 0`;

/** Tenant-scoped directory queries. Implements `PartyDirectoryPort` and `DirectoryAdminPort`. */
export function createDirectoryRepo(db: Db, organizationId: string) {
  const inTenant = eq(dirParties.organizationId, organizationId);
  // Table names are spelled out in the subqueries: Drizzle drops the qualifier from `${column}`
  // in single-table selects, and a bare `id` there would mean the subquery's own table. Each
  // names the organization, so that its index is used and no other club's rows are read.
  const activeMemberOn = (date: string) =>
    sql<number>`exists (select 1 from dir_memberships m where m.organization_id = ${organizationId} and m.party_id = dir_parties.id and m.status = 'active' and m.valid_from <= ${date} and m.grace_until >= ${date})`;
  const projectionSelect = {
    party: dirParties,
    taxCode: primaryIdentifierSql(organizationId, "codice_fiscale"),
    vatNumber: primaryIdentifierSql(organizationId, "vat_number"),
    email: primaryContactSql(organizationId, "email"),
    phone: primaryContactSql(organizationId, "phone"),
  };

  const findParty = async (where: ReturnType<typeof eq>) => {
    const row = await db.select(projectionSelect).from(dirParties).where(and(inTenant, where)).get();
    return row ? toRef(row) : null;
  };

  const contactsOf = (partyId: string) =>
    db
      .select()
      .from(dirPartyContacts)
      .where(and(eq(dirPartyContacts.organizationId, organizationId), eq(dirPartyContacts.partyId, partyId)))
      .orderBy(desc(dirPartyContacts.isPreferred), sql`${dirPartyContacts.createdAt} asc`);

  const identifiersOf = (partyId: string) =>
    db
      .select()
      .from(dirPartyIdentifiers)
      .where(and(eq(dirPartyIdentifiers.organizationId, organizationId), eq(dirPartyIdentifiers.partyId, partyId)))
      .orderBy(desc(dirPartyIdentifiers.isPrimary), sql`${dirPartyIdentifiers.createdAt} asc`);

  /** The writes that make `rawValue` the party's preferred contact (`null` removes it), given the stored ones. */
  const contactWrites = (
    partyId: string,
    channel: "email" | "phone",
    rawValue: string | null | undefined,
    stored: (typeof dirPartyContacts.$inferSelect)[],
  ): BatchItem<"sqlite">[] => {
    if (rawValue === undefined) return [];
    const trimmed = rawValue?.trim() || null;
    const value = channel === "email" ? (trimmed?.toLowerCase() ?? null) : trimmed;
    const existing = stored.filter((contact) => contact.channel === channel);
    const preferred = existing[0];
    const row = (id: string) => and(eq(dirPartyContacts.organizationId, organizationId), eq(dirPartyContacts.id, id));
    if (!value) return preferred ? [db.delete(dirPartyContacts).where(row(preferred.id))] : [];
    const duplicate = existing.find((contact) => contact.value === value);
    if (duplicate) {
      return [
        db
          .update(dirPartyContacts)
          .set({ isPreferred: false })
          .where(
            and(
              eq(dirPartyContacts.organizationId, organizationId),
              eq(dirPartyContacts.partyId, partyId),
              eq(dirPartyContacts.channel, channel),
            ),
          ),
        db.update(dirPartyContacts).set({ isPreferred: true }).where(row(duplicate.id)),
      ];
    }
    if (preferred) return [db.update(dirPartyContacts).set({ value, isPreferred: true }).where(row(preferred.id))];
    const label = channel === "email" ? "personal" : "mobile";
    return [
      db
        .insert(dirPartyContacts)
        .values({ id: newId("cnt"), organizationId, partyId, channel, value, label, isPreferred: true })
        .onConflictDoNothing(),
    ];
  };

  /** The same for the party's primary identifier of that kind. */
  const identifierWrites = (
    partyId: string,
    kind: "codice_fiscale" | "vat_number",
    rawValue: string | null | undefined,
    stored: (typeof dirPartyIdentifiers.$inferSelect)[],
  ): BatchItem<"sqlite">[] => {
    if (rawValue === undefined) return [];
    const value = rawValue?.trim().toUpperCase() || null;
    const primary = stored.find((identifier) => identifier.kind === kind);
    const row = (id: string) =>
      and(eq(dirPartyIdentifiers.organizationId, organizationId), eq(dirPartyIdentifiers.id, id));
    if (!value) return primary ? [db.delete(dirPartyIdentifiers).where(row(primary.id))] : [];
    if (primary) return [db.update(dirPartyIdentifiers).set({ value, isPrimary: true }).where(row(primary.id))];
    return [
      db
        .insert(dirPartyIdentifiers)
        .values({ id: newId("pid"), organizationId, partyId, kind, value, isPrimary: true }),
    ];
  };

  /** The join requests about a person: the one they came with, and settled ones that only looked like them. */
  const requestsAbout = (partyId: string) =>
    and(
      eq(memRequests.organizationId, organizationId),
      or(
        eq(memRequests.partyId, partyId),
        and(isNull(memRequests.partyId), eq(memRequests.matchedPartyId, partyId), ne(memRequests.status, "submitted")),
      ),
    );

  return {
    getPartyById: (partyId: string) => findParty(eq(dirParties.id, partyId)),
    getPartyByUserId: (userId: string) => findParty(eq(dirParties.userId, userId)),
    listPeople: (userId: string) => listPeople(db, userId, organizationId),
    getPartyByCode: (code: string) => findParty(eq(dirParties.code, code)),
    getPartyByIdempotencyKey: (key: string) => findParty(eq(dirParties.idempotencyKey, key)),

    async getPartyFiscalContext(partyId: string, onDate: string) {
      const row = await db
        .select({ ...projectionSelect, isActiveMember: activeMemberOn(onDate) })
        .from(dirParties)
        .where(and(inTenant, eq(dirParties.id, partyId)))
        .get();
      if (!row) return null;
      const party = toRef(row);
      const isActiveMember = Boolean(row.isActiveMember);
      const isInstructor = party.tags.includes("instructor");
      const pricingRole = isInstructor ? "instructor" : isActiveMember ? "member" : "non_member";
      return { party, isActiveMember, isInstructor, pricingRole } as const;
    },

    async searchParties(params: { query: string; filterTag?: string; activeMemberOn: string; limit?: number }) {
      const rows = await db
        .select({
          ...projectionSelect,
          isActiveMember: activeMemberOn(params.activeMemberOn),
          // Membership cards and the fleet's boat log, never the ledger.
          lastActivityDate: sql<string | null>`(select max(d) from (
            select max(m.valid_from) as d from dir_memberships m where m.organization_id = ${organizationId} and m.party_id = dir_parties.id and m.status = 'active'
            union all
            select max(l.date) from flt_boat_logs l where l.organization_id = ${organizationId} and l.status = 'active'
              and (l.instructor_party_id = dir_parties.id or l.participant_party_ids_json like '%' || dir_parties.id || '%')
          ))`,
        })
        .from(dirParties)
        .where(
          and(
            inTenant,
            eq(dirParties.active, true),
            // SQLite folds case for ASCII only: the capitals find a name stored as "NICOLÒ".
            or(
              contains(dirParties.displayName, params.query),
              contains(dirParties.displayName, params.query.toUpperCase()),
            ),
            params.filterTag ? like(dirParties.tagsJson, `%"${params.filterTag.replace(/[%_"]/g, "")}"%`) : undefined,
          ),
        )
        .orderBy(dirParties.displayName, dirParties.id)
        // shortcut: substring scan capped at 50 rows, add an FTS index when a directory outgrows it.
        .limit(Math.min(params.limit ?? 20, 50));
      return rows.map((row) => ({
        ...toRef(row),
        isActiveMember: Boolean(row.isActiveMember),
        lastActivityDate: row.lastActivityDate,
      }));
    },

    async hasMembership(partyId: string, seasonYear: number, cardType?: string, validTo?: string) {
      const row = await db
        .select({ id: dirMemberships.id })
        .from(dirMemberships)
        .where(
          and(
            eq(dirMemberships.organizationId, organizationId),
            eq(dirMemberships.partyId, partyId),
            or(eq(dirMemberships.seasonYear, seasonYear), validTo ? eq(dirMemberships.validTo, validTo) : undefined),
            cardType ? eq(dirMemberships.cardType, cardType) : undefined,
            inArray(dirMemberships.status, ["pending_payment", "active"]),
          ),
        )
        .get();
      return row !== undefined;
    },

    /** The party with its contacts and identifiers: all of it lands, or none of it. */
    async insertParty({ tags, crmTags, email, phone, taxCode, vatNumber, ...values }: PartyValues) {
      const id = newId("pty");
      await db.batch([
        db.insert(dirParties).values({
          id,
          code: values.code ?? null,
          kind: values.kind,
          displayName: values.displayName,
          firstName: values.firstName ?? null,
          lastName: values.lastName ?? null,
          birthDate: values.birthDate ?? null,
          birthPlace: values.birthPlace ?? null,
          birthProvince: values.birthProvince ?? null,
          notes: values.notes ?? null,
          userId: values.userId,
          idempotencyKey: values.idempotencyKey,
          organizationId,
          tagsJson: JSON.stringify(tags),
          crmTagsJson: JSON.stringify(crmTags ?? []),
        }),
        ...contactWrites(id, "email", email, []),
        ...contactWrites(id, "phone", phone, []),
        ...identifierWrites(id, "codice_fiscale", taxCode, []),
        ...identifierWrites(id, "vat_number", vatNumber, []),
      ]);
      const party = await findParty(eq(dirParties.id, id));
      if (!party) throw new Error("The party was not inserted");
      return party;
    },

    /** One person of an import, all of it or none. */
    async importPerson(person: PersonImport, by: { userId: string; at: number }) {
      const { partyId, isNew, email, phone, address, certificate, guardianName } = person;
      const { tags, ...values } = person.party;
      const party = { ...values, ...(tags && { tagsJson: JSON.stringify(tags) }) };
      const theirs = { organizationId, partyId };
      const excluded = (column: string) => sql.raw(`excluded.${column}`);
      await db.batch([
        isNew
          ? db
              .insert(dirParties)
              .values({ ...party, id: partyId, organizationId, kind: "person", idempotencyKey: `import_${partyId}` })
          : db
              .update(dirParties)
              .set({ ...party, updatedAt: by.at })
              .where(and(inTenant, eq(dirParties.id, partyId))),
        ...contactWrites(partyId, "email", email ?? undefined, []),
        ...contactWrites(partyId, "phone", phone ?? undefined, []),
        ...(address
          ? [db.insert(dirPartyAddresses).values({ ...theirs, ...address, label: "residence", isPrimary: true })]
          : []),
        ...person.identifiers.map((identifier) =>
          db
            .insert(dirPartyIdentifiers)
            .values({ ...theirs, ...identifier })
            .onConflictDoUpdate({
              target: dirPartyIdentifiers.id,
              set: {
                issuer: excluded("issuer"),
                issuedOn: excluded("issued_on"),
                expiresOn: excluded("expires_on"),
                updatedAt: by.at,
              },
            }),
        ),
        ...person.cards.map((card) =>
          db
            .insert(dirMemberships)
            .values({
              ...card,
              ...theirs,
              status: "active",
              issuedAt: card.federationStatus === "issued" ? by.at : null,
            })
            .onConflictDoUpdate({
              target: dirMemberships.id,
              set: {
                externalCardNumber: excluded("external_card_number"),
                federationStatus: excluded("federation_status"),
                issuedAt: excluded("issued_at"),
              },
            }),
        ),
        ...(certificate
          ? [
              db.insert(memMedicalCertificates).values({
                ...theirs,
                ...certificate,
                status: "approved",
                reviewedByUserId: by.userId,
                reviewedAt: by.at,
              }),
            ]
          : []),
        ...(guardianName
          ? [
              db
                .insert(memMemberRecords)
                .values({ ...theirs, guardianName })
                .onConflictDoUpdate({ target: memMemberRecords.partyId, set: { guardianName, updatedAt: by.at } }),
            ]
          : []),
      ]);
    },

    /** Every party, archived ones included, with the role and login email linked to it (if still a member). */
    async listParties() {
      const rows = await db
        .select({ ...projectionSelect, memberRole: member.role, loginEmail: user.email })
        .from(dirParties)
        .leftJoin(member, and(eq(member.userId, dirParties.userId), eq(member.organizationId, organizationId)))
        .leftJoin(user, eq(user.id, dirParties.userId))
        .where(inTenant)
        .orderBy(dirParties.displayName, dirParties.id);
      return rows.map((row) => ({ ...toDetails(row, row.loginEmail ?? null), memberRole: row.memberRole }));
    },

    async getPartyDetails(partyId: string) {
      const row = await db
        .select({ ...projectionSelect, memberRole: member.role, loginEmail: user.email })
        .from(dirParties)
        .leftJoin(member, and(eq(member.userId, dirParties.userId), eq(member.organizationId, organizationId)))
        .leftJoin(user, eq(user.id, dirParties.userId))
        .where(and(inTenant, eq(dirParties.id, partyId)))
        .get();
      return row ? { ...toDetails(row, row.loginEmail ?? null), memberRole: row.memberRole } : null;
    },

    async updateParty(
      partyId: string,
      {
        tags,
        crmTags,
        email,
        phone,
        taxCode,
        vatNumber,
        ...values
      }: Partial<PartyIdentity & Pick<Party, "active"> & { tags: string[]; crmTags: string[] } & PartyProjectionInputs>,
    ) {
      const [current, contacts, identifiers] = await Promise.all([
        findParty(eq(dirParties.id, partyId)),
        contactsOf(partyId),
        identifiersOf(partyId),
      ]);
      if (!current) return null;
      const patch = {
        ...values,
        ...(tags ? { tagsJson: JSON.stringify(tags) } : {}),
        ...(crmTags ? { crmTagsJson: JSON.stringify(crmTags) } : {}),
        updatedAt: Date.now(),
      };
      await db.batch([
        db
          .update(dirParties)
          .set(patch)
          .where(and(inTenant, eq(dirParties.id, partyId))),
        ...contactWrites(partyId, "email", email, contacts),
        ...contactWrites(partyId, "phone", phone, contacts),
        ...identifierWrites(partyId, "codice_fiscale", taxCode, identifiers),
        ...identifierWrites(partyId, "vat_number", vatNumber, identifiers),
      ]);
      return findParty(eq(dirParties.id, partyId));
    },

    /** The stored files that go with a person: certificates and what their join requests carried. */
    async listPersonFiles(partyId: string) {
      const [certs, requests] = await Promise.all([
        db
          .select({ key: memMedicalCertificates.fileStorageKey })
          .from(memMedicalCertificates)
          .where(
            and(eq(memMedicalCertificates.organizationId, organizationId), eq(memMedicalCertificates.partyId, partyId)),
          ),
        db
          .select({ pdf: memRequests.signedPdfStorageKey, cert: memRequests.medicalCertStorageKey })
          .from(memRequests)
          .where(requestsAbout(partyId)),
      ]);
      const keys = [...certs.map(({ key }) => key), ...requests.flatMap(({ pdf, cert }) => [pdf, cert])];
      return [...new Set(keys)].flatMap((key) => key ?? []);
    },

    /** Clears a person's private data, all of it or none, and archives them: their name and tax code stay. */
    async erasePerson(partyId: string) {
      const theirs = (table: { organizationId: AnySQLiteColumn; partyId: AnySQLiteColumn }) =>
        and(eq(table.organizationId, organizationId), eq(table.partyId, partyId));
      const emails = db
        .select({ email: dirPartyContacts.value })
        .from(dirPartyContacts)
        .where(and(theirs(dirPartyContacts), eq(dirPartyContacts.channel, "email")));
      await db.batch([
        db
          .update(dirParties)
          .set({
            userId: null,
            birthDate: null,
            birthPlace: null,
            birthProvince: null,
            notes: null,
            crmTagsJson: "[]",
            active: false,
          })
          .where(and(inTenant, eq(dirParties.id, partyId))),
        // Old invitations hold the address too; found through the contacts, so before those go.
        db
          .delete(invitation)
          .where(
            and(
              eq(invitation.organizationId, organizationId),
              inArray(invitation.email, emails),
              or(ne(invitation.status, "pending"), lte(invitation.expiresAt, new Date())),
            ),
          ),
        db.delete(dirPartyContacts).where(theirs(dirPartyContacts)),
        db.delete(dirPartyAddresses).where(theirs(dirPartyAddresses)),
        db
          .delete(dirPartyIdentifiers)
          .where(and(theirs(dirPartyIdentifiers), ne(dirPartyIdentifiers.kind, "codice_fiscale"))),
        db.delete(dirPartyConsents).where(theirs(dirPartyConsents)),
        db.delete(memMemberRecords).where(theirs(memMemberRecords)),
        db.delete(memMedicalCertificates).where(theirs(memMedicalCertificates)),
        db.delete(memRequests).where(requestsAbout(partyId)),
      ]);
    },

    /** Links a login to the party, or unlinks it with `null`. */
    setPartyUser: async (partyId: string, userId: string | null) => {
      await db
        .update(dirParties)
        .set({ userId, updatedAt: Date.now() })
        .where(and(inTenant, eq(dirParties.id, partyId)));
    },

    /** Membership cards (active and pending payment), newest season first; one party's, or everyone's. */
    listMemberships: (partyId?: string) =>
      db
        .select({
          id: dirMemberships.id,
          partyId: dirMemberships.partyId,
          seasonYear: dirMemberships.seasonYear,
          cardType: dirMemberships.cardType,
          validFrom: dirMemberships.validFrom,
          validTo: dirMemberships.validTo,
          graceUntil: dirMemberships.graceUntil,
          status: dirMemberships.status,
          federationStatus: dirMemberships.federationStatus,
          externalCardNumber: dirMemberships.externalCardNumber,
          issuedAt: dirMemberships.issuedAt,
          sourceOperationId: dirMemberships.sourceOperationId,
        })
        .from(dirMemberships)
        .where(
          and(
            eq(dirMemberships.organizationId, organizationId),
            inArray(dirMemberships.status, ["pending_payment", "active"]),
            partyId ? eq(dirMemberships.partyId, partyId) : undefined,
          ),
        )
        .orderBy(sql`${dirMemberships.seasonYear} desc`),

    /** Raw medical certificate snapshots (newest first) so `@capp/core` computes validity without leaking files. */
    listMedicalCertSnapshots: (partyId?: string) =>
      db
        .select({
          id: memMedicalCertificates.id,
          partyId: memMedicalCertificates.partyId,
          status: memMedicalCertificates.status,
          expiresOn: memMedicalCertificates.expiresOn,
        })
        .from(memMedicalCertificates)
        .where(
          and(
            eq(memMedicalCertificates.organizationId, organizationId),
            partyId ? eq(memMedicalCertificates.partyId, partyId) : undefined,
          ),
        )
        .orderBy(desc(memMedicalCertificates.createdAt)),

    /** Invitations for parties to sign in as themselves that are still waiting to be accepted. */
    listPendingInvitations: (partyId?: string) =>
      db
        .select({
          partyId: dirPartyInvitations.partyId,
          invitationId: invitation.id,
          email: invitation.email,
          role: invitation.role,
          expiresAt: invitation.expiresAt,
        })
        .from(dirPartyInvitations)
        .innerJoin(invitation, eq(invitation.id, dirPartyInvitations.invitationId))
        .where(
          and(
            eq(dirPartyInvitations.organizationId, organizationId),
            partyId ? eq(dirPartyInvitations.partyId, partyId) : undefined,
            eq(dirPartyInvitations.kind, "self"),
            stillPending(),
          ),
        ),

    linkInvitation: async (partyId: string, invitationId: string, kind: "self" | "grant" = "self") => {
      await db
        .insert(dirPartyInvitations)
        .values({ organizationId, partyId, invitationId, kind })
        .onConflictDoNothing();
    },

    unlinkInvitations: async (partyId: string) => {
      await db
        .delete(dirPartyInvitations)
        .where(
          and(
            eq(dirPartyInvitations.organizationId, organizationId),
            eq(dirPartyInvitations.partyId, partyId),
            eq(dirPartyInvitations.kind, "self"),
          ),
        );
    },

    /** The invitation waiting for that address, whoever it was sent for, and how many parties wait on it. */
    findPendingInvitation: async (email: string) =>
      (await db
        .select({
          invitationId: invitation.id,
          role: invitation.role,
          parties: sql<number>`(select count(*) from dir_party_invitations l where l.organization_id = ${organizationId} and l.invitation_id = invitation.id)`,
        })
        .from(invitation)
        .where(
          and(eq(invitation.organizationId, organizationId), eq(invitation.email, email.toLowerCase()), stillPending()),
        )
        .get()) ?? null,

    /** Who acts for the party besides themselves: the logins that can already, then those still invited. */
    async listPartyGrants(partyId: string) {
      const [active, invited] = await Promise.all([
        db
          .select({ email: user.email, name: user.name })
          .from(dirPartyGrants)
          .innerJoin(member, eq(member.id, dirPartyGrants.memberId))
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(dirPartyGrants.organizationId, organizationId), eq(dirPartyGrants.partyId, partyId)))
          .orderBy(user.name),
        db
          .select({ email: invitation.email })
          .from(dirPartyInvitations)
          .innerJoin(invitation, eq(invitation.id, dirPartyInvitations.invitationId))
          .where(
            and(
              eq(dirPartyInvitations.organizationId, organizationId),
              eq(dirPartyInvitations.partyId, partyId),
              eq(dirPartyInvitations.kind, "grant"),
              stillPending(),
            ),
          )
          .orderBy(invitation.email),
      ]);
      return [
        ...active.map((row) => ({ ...row, status: "active" as const })),
        ...invited.map((row) => ({ ...row, name: null, status: "invited" as const })),
      ];
    },

    addPartyGrant: async (partyId: string, memberId: string) => {
      await db.insert(dirPartyGrants).values({ organizationId, partyId, memberId }).onConflictDoNothing();
    },

    /** Ends what that address may do for the party, and what a waiting invitation would let it do. */
    async removePartyGrant(partyId: string, email: string) {
      const address = email.toLowerCase();
      await db.batch([
        db.delete(dirPartyGrants).where(
          and(
            eq(dirPartyGrants.organizationId, organizationId),
            eq(dirPartyGrants.partyId, partyId),
            inArray(
              dirPartyGrants.memberId,
              db
                .select({ id: member.id })
                .from(member)
                .innerJoin(user, eq(user.id, member.userId))
                .where(and(eq(member.organizationId, organizationId), eq(user.email, address))),
            ),
          ),
        ),
        db.delete(dirPartyInvitations).where(
          and(
            eq(dirPartyInvitations.organizationId, organizationId),
            eq(dirPartyInvitations.partyId, partyId),
            eq(dirPartyInvitations.kind, "grant"),
            inArray(
              dirPartyInvitations.invitationId,
              db
                .select({ id: invitation.id })
                .from(invitation)
                .where(and(eq(invitation.organizationId, organizationId), eq(invitation.email, address))),
            ),
          ),
        ),
      ]);
    },

    /** The membership of a login in this organization. */
    getMember: async (userId: string) =>
      (await db
        .select({ id: member.id, role: member.role })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        .get()) ?? null,

    countOwners: async () =>
      (
        await db
          .select({ count: sql<number>`count(*)` })
          .from(member)
          .where(and(eq(member.organizationId, organizationId), sql`',' || ${member.role} || ',' like '%,owner,%'`))
          .get()
      )?.count ?? 0,

    findMemberUserId: async (email: string) =>
      (
        await db
          .select({ userId: member.userId })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(member.organizationId, organizationId), eq(user.email, email.toLowerCase())))
          .get()
      )?.userId ?? null,

    getInstructorCompliance: async (partyId: string, seasonYear: number) =>
      (await db
        .select()
        .from(dirInstructorCompliance)
        .where(
          and(
            eq(dirInstructorCompliance.organizationId, organizationId),
            eq(dirInstructorCompliance.partyId, partyId),
            eq(dirInstructorCompliance.seasonYear, seasonYear),
          ),
        )
        .get()) ?? null,

    listInstructorCompliance: (seasonYear: number) =>
      db
        .select()
        .from(dirInstructorCompliance)
        .where(
          and(
            eq(dirInstructorCompliance.organizationId, organizationId),
            eq(dirInstructorCompliance.seasonYear, seasonYear),
          ),
        ),

    upsertInstructorCompliance: async (values: {
      partyId: string;
      seasonYear: number;
      rasdRegistered: boolean;
      rasdRegisteredAt: number | null;
      collaborationAgreementStatus: "missing" | "pending_signature" | "signed";
      collaborationAgreementSignedAt: number | null;
      trainingCardStatus: "not_due" | "to_issue" | "issued";
      trainingCardMembershipId: string | null;
      compensationDeclarationStatus: "missing" | "received";
      notes: string | null;
    }) => {
      const updatedAt = Date.now();
      const row = await db
        .insert(dirInstructorCompliance)
        .values({ ...values, organizationId, updatedAt })
        .onConflictDoUpdate({
          target: [
            dirInstructorCompliance.organizationId,
            dirInstructorCompliance.partyId,
            dirInstructorCompliance.seasonYear,
          ],
          set: { ...values, updatedAt },
        })
        .returning()
        .get();
      return row;
    },
  };
}
