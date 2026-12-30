import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "../index.ts";
import {
  bkReceipts,
  dirMemberships,
  dirParties,
  dirPartyContacts,
  dirPartyIdentifiers,
  memCardTypes,
  memMedicalCertificates,
  memRequests,
} from "../schema.ts";
import { primaryContactSql, primaryIdentifierSql } from "./directory.ts";

type CardTypeInsert = typeof memCardTypes.$inferInsert;
type MedicalCertRow = typeof memMedicalCertificates.$inferSelect;
type RequestRow = typeof memRequests.$inferSelect;

const toCardView = (row: typeof dirMemberships.$inferSelect) => ({
  id: row.id,
  partyId: row.partyId,
  seasonYear: row.seasonYear,
  cardType: row.cardType,
  validFrom: row.validFrom,
  validTo: row.validTo,
  graceUntil: row.graceUntil,
  status: row.status,
  federationStatus: row.federationStatus,
  externalCardNumber: row.externalCardNumber,
  issuedAt: row.issuedAt,
  sourceOperationId: row.sourceOperationId,
});

const toPartyMatch = (row: {
  id: string;
  displayName: string;
  email: string | null;
  taxCode: string | null;
  tagsJson: string;
}) => ({
  id: row.id,
  displayName: row.displayName,
  email: row.email,
  taxCode: row.taxCode,
  tags: JSON.parse(row.tagsJson) as string[],
});

export function createMembershipRepo(db: Db, organizationId: string) {
  return {
    listCardTypes: (activeOnly = false) =>
      db
        .select({
          id: memCardTypes.id,
          code: memCardTypes.code,
          name: memCardTypes.name,
          description: memCardTypes.description,
          isBase: memCardTypes.isBase,
          requiresMedicalCert: memCardTypes.requiresMedicalCert,
          requestable: memCardTypes.requestable,
          federationPartyCode: memCardTypes.federationPartyCode,
          periodEndMonth: memCardTypes.periodEndMonth,
          periodEndDay: memCardTypes.periodEndDay,
          graceDays: memCardTypes.graceDays,
          sortOrder: memCardTypes.sortOrder,
          active: memCardTypes.active,
        })
        .from(memCardTypes)
        .where(
          and(eq(memCardTypes.organizationId, organizationId), activeOnly ? eq(memCardTypes.active, true) : undefined),
        )
        .orderBy(asc(memCardTypes.sortOrder), asc(memCardTypes.code)),

    async insertCardType(row: Omit<CardTypeInsert, "organizationId" | "createdAt">) {
      const inserted = await db
        .insert(memCardTypes)
        .values({ ...row, organizationId })
        .returning()
        .get();
      const { organizationId: _o, createdAt: _c, ...rest } = inserted;
      return rest;
    },

    async updateCardType(
      code: string,
      patch: Partial<
        Pick<
          CardTypeInsert,
          | "name"
          | "description"
          | "isBase"
          | "requiresMedicalCert"
          | "requestable"
          | "federationPartyCode"
          | "periodEndMonth"
          | "periodEndDay"
          | "graceDays"
          | "sortOrder"
          | "active"
        >
      >,
    ) {
      const updated = await db
        .update(memCardTypes)
        .set(patch)
        .where(and(eq(memCardTypes.organizationId, organizationId), eq(memCardTypes.code, code)))
        .returning()
        .get();
      if (!updated) return null;
      const { organizationId: _o, createdAt: _c, ...rest } = updated;
      return rest;
    },

    async deleteCardType(code: string) {
      const deleted = await db
        .delete(memCardTypes)
        .where(and(eq(memCardTypes.organizationId, organizationId), eq(memCardTypes.code, code)))
        .returning({ id: memCardTypes.id });
      return deleted.length > 0;
    },

    countMembershipsByCardType: (code: string) =>
      db.$count(
        dirMemberships,
        and(eq(dirMemberships.organizationId, organizationId), eq(dirMemberships.cardType, code)),
      ),

    async listMedicalCerts(filter: { partyId?: string; status?: MedicalCertRow["status"] }) {
      const rows = await db
        .select({
          cert: memMedicalCertificates,
          partyDisplayName: dirParties.displayName,
          partyEmail: primaryContactSql(organizationId, "email"),
        })
        .from(memMedicalCertificates)
        .innerJoin(
          dirParties,
          and(eq(dirParties.id, memMedicalCertificates.partyId), eq(dirParties.organizationId, organizationId)),
        )
        .where(
          and(
            eq(memMedicalCertificates.organizationId, organizationId),
            filter.partyId ? eq(memMedicalCertificates.partyId, filter.partyId) : undefined,
            filter.status ? eq(memMedicalCertificates.status, filter.status) : undefined,
          ),
        )
        .orderBy(desc(memMedicalCertificates.createdAt));
      return rows.map(({ cert, ...party }) => ({ ...cert, ...party }));
    },

    async getMedicalCertById(id: string) {
      const row = await db
        .select()
        .from(memMedicalCertificates)
        .where(and(eq(memMedicalCertificates.organizationId, organizationId), eq(memMedicalCertificates.id, id)))
        .get();
      return row ?? null;
    },

    async insertMedicalCert(
      row: Pick<MedicalCertRow, "id" | "partyId" | "kind" | "issuedOn" | "expiresOn" | "status"> &
        Partial<MedicalCertRow>,
    ) {
      return db
        .insert(memMedicalCertificates)
        .values({ ...row, organizationId })
        .returning()
        .get();
    },

    async updateMedicalCert(
      id: string,
      patch: Partial<
        Pick<
          MedicalCertRow,
          "status" | "issuedOn" | "expiresOn" | "kind" | "reviewedByUserId" | "reviewedAt" | "rejectionReason"
        >
      >,
    ) {
      const row = await db
        .update(memMedicalCertificates)
        .set(patch)
        .where(and(eq(memMedicalCertificates.organizationId, organizationId), eq(memMedicalCertificates.id, id)))
        .returning()
        .get();
      return row ?? null;
    },

    async deleteMedicalCert(cert: Pick<MedicalCertRow, "id" | "fileStorageKey">) {
      await db.batch([
        db
          .update(memRequests)
          .set({
            medicalCertStorageKey: null,
            medicalCertFileName: null,
            medicalCertMimeType: null,
            medicalCertIssuedOn: null,
            medicalCertKind: null,
          })
          .where(
            and(
              eq(memRequests.organizationId, organizationId),
              or(
                // The id `certificateIdOf` in `@capp/core` gives a certificate that came with a request.
                eq(sql`'med_' || ${memRequests.id}`, cert.id),
                cert.fileStorageKey ? eq(memRequests.medicalCertStorageKey, cert.fileStorageKey) : undefined,
              ),
            ),
          ),
        db
          .delete(memMedicalCertificates)
          .where(
            and(eq(memMedicalCertificates.organizationId, organizationId), eq(memMedicalCertificates.id, cert.id)),
          ),
      ]);
    },

    async listFederationCards(filter: { status?: "to_issue" | "issued" | "all" }) {
      const status = filter.status ?? "to_issue";
      const rows = await db
        .select({
          membership: dirMemberships,
          partyDisplayName: dirParties.displayName,
          partyEmail: primaryContactSql(organizationId, "email"),
          partyTaxCode: primaryIdentifierSql(organizationId, "codice_fiscale"),
        })
        .from(dirMemberships)
        .innerJoin(dirParties, eq(dirParties.id, dirMemberships.partyId))
        .where(
          and(
            eq(dirMemberships.organizationId, organizationId),
            eq(dirMemberships.status, "active"),
            status === "all"
              ? inArray(dirMemberships.federationStatus, ["to_issue", "issued"])
              : eq(dirMemberships.federationStatus, status),
          ),
        )
        .orderBy(desc(dirMemberships.seasonYear), asc(dirParties.displayName));
      return rows.map((r) => ({
        ...toCardView(r.membership),
        partyDisplayName: r.partyDisplayName,
        partyEmail: r.partyEmail,
        partyTaxCode: r.partyTaxCode,
      }));
    },

    async voidImportedCard(membershipId: string) {
      const row = await db
        .update(dirMemberships)
        .set({ status: "voided" })
        .where(
          and(
            eq(dirMemberships.organizationId, organizationId),
            eq(dirMemberships.id, membershipId),
            eq(dirMemberships.status, "active"),
            isNull(dirMemberships.sourceOperationId),
          ),
        )
        .returning({ id: dirMemberships.id })
        .get();
      return row !== undefined;
    },

    async listPendingPaymentCards() {
      const rows = await db
        .select({
          membership: dirMemberships,
          partyDisplayName: dirParties.displayName,
          partyEmail: primaryContactSql(organizationId, "email"),
        })
        .from(dirMemberships)
        .innerJoin(dirParties, eq(dirParties.id, dirMemberships.partyId))
        .where(and(eq(dirMemberships.organizationId, organizationId), eq(dirMemberships.status, "pending_payment")))
        .orderBy(desc(dirMemberships.createdAt));
      return rows.map((r) => ({
        ...toCardView(r.membership),
        partyDisplayName: r.partyDisplayName,
        partyEmail: r.partyEmail,
      }));
    },

    async getMembershipById(membershipId: string) {
      const row = await db
        .select()
        .from(dirMemberships)
        .where(and(eq(dirMemberships.organizationId, organizationId), eq(dirMemberships.id, membershipId)))
        .get();
      return row ? toCardView(row) : null;
    },

    async markCardIssued(membershipId: string, externalCardNumber: string, issuedAt: number) {
      const row = await db
        .update(dirMemberships)
        .set({ federationStatus: "issued", externalCardNumber, issuedAt })
        .where(
          and(
            eq(dirMemberships.organizationId, organizationId),
            eq(dirMemberships.id, membershipId),
            eq(dirMemberships.status, "active"),
            inArray(dirMemberships.federationStatus, ["to_issue", "issued"]),
          ),
        )
        .returning()
        .get();
      return row ? toCardView(row) : null;
    },

    async findRequestByIdempotencyKey(key: string) {
      const row = await db
        .select()
        .from(memRequests)
        .where(and(eq(memRequests.organizationId, organizationId), eq(memRequests.idempotencyKey, key)))
        .get();
      return row ?? null;
    },

    async insertRequest(
      row: Omit<
        RequestRow,
        | "organizationId"
        | "createdAt"
        | "reviewedByUserId"
        | "reviewedAt"
        | "rejectionReason"
        | "operationId"
        | "partyId"
      >,
    ) {
      return db
        .insert(memRequests)
        .values({ ...row, organizationId })
        .returning()
        .get();
    },

    async listRequests(filter: { status?: RequestRow["status"] }) {
      const rows = await db
        .select({
          request: memRequests,
          partyId: dirParties.id,
          displayName: dirParties.displayName,
          email: primaryContactSql(organizationId, "email"),
          taxCode: primaryIdentifierSql(organizationId, "codice_fiscale"),
        })
        .from(memRequests)
        .leftJoin(
          dirParties,
          and(eq(dirParties.id, memRequests.matchedPartyId), eq(dirParties.organizationId, organizationId)),
        )
        .where(
          and(
            eq(memRequests.organizationId, organizationId),
            filter.status ? eq(memRequests.status, filter.status) : undefined,
          ),
        )
        .orderBy(desc(memRequests.createdAt));
      return rows.map(({ request, partyId, displayName, email, taxCode }) => ({
        ...request,
        matchedParty: partyId && displayName ? { id: partyId, displayName, email, taxCode } : null,
      }));
    },

    async getRequestById(id: string) {
      const row = await db
        .select()
        .from(memRequests)
        .where(and(eq(memRequests.organizationId, organizationId), eq(memRequests.id, id)))
        .get();
      return row ?? null;
    },

    async claimRequest(id: string, claimedAt: number, staleBefore: number) {
      const row = await db
        .update(memRequests)
        .set({ reviewedAt: claimedAt })
        .where(
          and(
            eq(memRequests.organizationId, organizationId),
            eq(memRequests.id, id),
            eq(memRequests.status, "submitted"),
            or(isNull(memRequests.reviewedAt), lt(memRequests.reviewedAt, staleBefore)),
          ),
        )
        .returning()
        .get();
      return row ?? null;
    },

    async updateClaimedRequest(
      id: string,
      claimedAt: number,
      patch: Partial<
        Pick<
          RequestRow,
          | "status"
          | "partyId"
          | "operationId"
          | "reviewedByUserId"
          | "reviewedAt"
          | "rejectionReason"
          | "signedPdfStorageKey"
          | "medicalCertStorageKey"
          | "medicalCertIssuedOn"
          | "medicalCertKind"
        >
      >,
    ) {
      const row = await db
        .update(memRequests)
        .set(patch)
        .where(
          and(
            eq(memRequests.organizationId, organizationId),
            eq(memRequests.id, id),
            eq(memRequests.status, "submitted"),
            eq(memRequests.reviewedAt, claimedAt),
          ),
        )
        .returning()
        .get();
      return row ?? null;
    },

    async findPartiesByEmail(email: string) {
      const normalized = email.trim().toLowerCase();
      const rows = await db
        .select({
          id: dirParties.id,
          displayName: dirParties.displayName,
          email: primaryContactSql(organizationId, "email"),
          taxCode: primaryIdentifierSql(organizationId, "codice_fiscale"),
          tagsJson: dirParties.tagsJson,
        })
        .from(dirParties)
        .where(
          and(
            eq(dirParties.organizationId, organizationId),
            sql`EXISTS (SELECT 1 FROM ${dirPartyContacts} c WHERE c.organization_id = ${organizationId} AND c.party_id = dir_parties.id AND c.channel = 'email' AND LOWER(c.value) = ${normalized})`,
          ),
        );
      return rows.map(toPartyMatch);
    },

    async findPartyByTaxCode(taxCode: string) {
      const normalized = taxCode.trim().toUpperCase();
      const row = await db
        .select({
          id: dirParties.id,
          displayName: dirParties.displayName,
          email: primaryContactSql(organizationId, "email"),
          taxCode: primaryIdentifierSql(organizationId, "codice_fiscale"),
          tagsJson: dirParties.tagsJson,
        })
        .from(dirParties)
        .where(
          and(
            eq(dirParties.organizationId, organizationId),
            sql`EXISTS (SELECT 1 FROM ${dirPartyIdentifiers} pid WHERE pid.organization_id = ${organizationId} AND pid.party_id = dir_parties.id AND pid.kind = 'codice_fiscale' AND UPPER(pid.value) = ${normalized})`,
          ),
        )
        .get();
      return row ? toPartyMatch(row) : null;
    },

    listReceiptsForParty: (partyId: string) =>
      db
        .select({
          id: bkReceipts.id,
          operationId: bkReceipts.operationId,
          formattedNumber: bkReceipts.formattedNumber,
          issueDate: bkReceipts.issueDate,
          totalCents: bkReceipts.totalCents,
          paymentMethod: bkReceipts.paymentMethod,
          status: bkReceipts.status,
        })
        .from(bkReceipts)
        .where(and(eq(bkReceipts.organizationId, organizationId), eq(bkReceipts.beneficiaryPartyId, partyId)))
        .orderBy(desc(bkReceipts.receiptYear), desc(bkReceipts.sequenceNo)),
  };
}
