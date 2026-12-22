import { and, asc, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { newId } from "../id.ts";
import type { Db } from "../index.ts";
import {
  crmConsentPurposes,
  crmSegments,
  crsCourses,
  crsCourseTemplates,
  crsEnrollments,
  dirPartyAddresses,
  dirPartyConsents,
  dirPartyContacts,
  dirPartyIdentifiers,
  memMemberRecords,
} from "../schema.ts";

type ContactInput = {
  id?: string | undefined;
  channel: "email" | "phone";
  value: string;
  label: string;
  isPreferred: boolean;
};

type AddressInput = {
  id?: string | undefined;
  label: string;
  street: string;
  postalCode?: string | null | undefined;
  city: string;
  province?: string | null | undefined;
  country: string;
  isPrimary: boolean;
};

type IdentifierInput = {
  id?: string | undefined;
  kind: string;
  value: string;
  issuer?: string | null | undefined;
  issuedOn?: string | null | undefined;
  expiresOn?: string | null | undefined;
  isPrimary: boolean;
};

type ConsentPurposeValues = {
  id?: string | undefined;
  code: string;
  name: string;
  description?: string | null | undefined;
  channel: "email" | "phone" | "media" | "other";
  showOnJoinForm: boolean;
  showInPortal: boolean;
  sortOrder: number;
  active: boolean;
};

type SegmentValues = {
  id?: string | undefined;
  name: string;
  description?: string | null | undefined;
  matchMode: "all" | "any";
  rules: unknown[];
  createdByUserId: string;
};

const normalizePreferred = (items: readonly ContactInput[]) => {
  const seenPreferred = new Set<string>();
  const deduped: ContactInput[] = [];
  const seenKey = new Set<string>();
  for (const item of items) {
    const value = item.channel === "email" ? item.value.trim().toLowerCase() : item.value.trim();
    const key = `${item.channel}:${value}`;
    if (!value || seenKey.has(key)) continue;
    seenKey.add(key);
    const keepPreferred = item.isPreferred && !seenPreferred.has(item.channel);
    if (keepPreferred) seenPreferred.add(item.channel);
    deduped.push({ ...item, value, isPreferred: keepPreferred });
  }
  for (const channel of ["email", "phone"] as const) {
    if (!seenPreferred.has(channel)) {
      const first = deduped.find((c) => c.channel === channel);
      if (first) first.isPreferred = true;
    }
  }
  return deduped;
};

export function createCrmRepo(db: Db, organizationId: string) {
  const runBatch = async (statements: BatchItem<"sqlite">[]) => {
    const [first, ...rest] = statements;
    if (first) await db.batch([first, ...rest]);
  };

  const toSegmentRow = (row: typeof crmSegments.$inferSelect) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    matchMode: row.matchMode,
    rules: JSON.parse(row.rulesJson),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  const listPartyContacts = (partyId?: string) =>
    db
      .select({
        id: dirPartyContacts.id,
        partyId: dirPartyContacts.partyId,
        channel: dirPartyContacts.channel,
        value: dirPartyContacts.value,
        label: dirPartyContacts.label,
        isPreferred: dirPartyContacts.isPreferred,
      })
      .from(dirPartyContacts)
      .where(
        and(
          eq(dirPartyContacts.organizationId, organizationId),
          partyId ? eq(dirPartyContacts.partyId, partyId) : undefined,
        ),
      )
      .orderBy(desc(dirPartyContacts.isPreferred), asc(dirPartyContacts.createdAt));

  const listPartyAddresses = (partyId?: string) =>
    db
      .select({
        id: dirPartyAddresses.id,
        partyId: dirPartyAddresses.partyId,
        label: dirPartyAddresses.label,
        street: dirPartyAddresses.street,
        postalCode: dirPartyAddresses.postalCode,
        city: dirPartyAddresses.city,
        province: dirPartyAddresses.province,
        country: dirPartyAddresses.country,
        isPrimary: dirPartyAddresses.isPrimary,
      })
      .from(dirPartyAddresses)
      .where(
        and(
          eq(dirPartyAddresses.organizationId, organizationId),
          partyId ? eq(dirPartyAddresses.partyId, partyId) : undefined,
        ),
      )
      .orderBy(desc(dirPartyAddresses.isPrimary), asc(dirPartyAddresses.createdAt));

  const listPartyIdentifiers = (partyId?: string) =>
    db
      .select({
        id: dirPartyIdentifiers.id,
        partyId: dirPartyIdentifiers.partyId,
        kind: dirPartyIdentifiers.kind,
        value: dirPartyIdentifiers.value,
        issuer: dirPartyIdentifiers.issuer,
        issuedOn: dirPartyIdentifiers.issuedOn,
        expiresOn: dirPartyIdentifiers.expiresOn,
        isPrimary: dirPartyIdentifiers.isPrimary,
      })
      .from(dirPartyIdentifiers)
      .where(
        and(
          eq(dirPartyIdentifiers.organizationId, organizationId),
          partyId ? eq(dirPartyIdentifiers.partyId, partyId) : undefined,
        ),
      )
      .orderBy(desc(dirPartyIdentifiers.isPrimary), asc(dirPartyIdentifiers.createdAt));

  const listPartyConsents = (partyId?: string) =>
    db
      .select({
        id: dirPartyConsents.id,
        partyId: dirPartyConsents.partyId,
        purposeCode: dirPartyConsents.purposeCode,
        granted: dirPartyConsents.granted,
        source: dirPartyConsents.source,
        noticeVersion: dirPartyConsents.noticeVersion,
        updatedAt: dirPartyConsents.updatedAt,
      })
      .from(dirPartyConsents)
      .where(
        and(
          eq(dirPartyConsents.organizationId, organizationId),
          partyId ? eq(dirPartyConsents.partyId, partyId) : undefined,
        ),
      )
      .orderBy(asc(dirPartyConsents.purposeCode));

  return {
    listConsentPurposes: (activeOnly = false) =>
      db
        .select({
          id: crmConsentPurposes.id,
          code: crmConsentPurposes.code,
          name: crmConsentPurposes.name,
          description: crmConsentPurposes.description,
          channel: crmConsentPurposes.channel,
          showOnJoinForm: crmConsentPurposes.showOnJoinForm,
          showInPortal: crmConsentPurposes.showInPortal,
          sortOrder: crmConsentPurposes.sortOrder,
          active: crmConsentPurposes.active,
        })
        .from(crmConsentPurposes)
        .where(
          and(
            eq(crmConsentPurposes.organizationId, organizationId),
            activeOnly ? eq(crmConsentPurposes.active, true) : undefined,
          ),
        )
        .orderBy(asc(crmConsentPurposes.sortOrder), asc(crmConsentPurposes.code)),

    async saveConsentPurpose(values: ConsentPurposeValues) {
      const data = {
        code: values.code.trim().toLowerCase(),
        name: values.name.trim(),
        description: values.description ?? null,
        channel: values.channel,
        showOnJoinForm: values.showOnJoinForm,
        showInPortal: values.showInPortal,
        sortOrder: values.sortOrder,
        active: values.active,
      };
      const row = values.id
        ? await db
            .update(crmConsentPurposes)
            .set(data)
            .where(and(eq(crmConsentPurposes.organizationId, organizationId), eq(crmConsentPurposes.id, values.id)))
            .returning()
            .get()
        : await db
            .insert(crmConsentPurposes)
            .values({ ...data, id: `cpr_${organizationId}_${data.code}`, organizationId })
            .onConflictDoUpdate({
              target: [crmConsentPurposes.organizationId, crmConsentPurposes.code],
              set: data,
            })
            .returning()
            .get();
      if (!row) throw new Error("Consent purpose not found");
      const { organizationId: _o, createdAt: _c, ...rest } = row;
      return rest;
    },

    listPartyContacts,
    async replacePartyContacts(partyId: string, rawContacts: ContactInput[]) {
      const contacts = normalizePreferred(rawContacts);
      const now = Date.now();
      const statements: BatchItem<"sqlite">[] = [
        db
          .delete(dirPartyContacts)
          .where(and(eq(dirPartyContacts.organizationId, organizationId), eq(dirPartyContacts.partyId, partyId))),
        ...contacts.map((c) =>
          db.insert(dirPartyContacts).values({
            id: c.id ?? newId("cnt"),
            organizationId,
            partyId,
            channel: c.channel,
            value: c.value,
            label: c.label,
            isPreferred: c.isPreferred,
            createdAt: now,
            updatedAt: now,
          }),
        ),
      ];
      await runBatch(statements);
      return listPartyContacts(partyId);
    },

    listPartyAddresses,
    async replacePartyAddresses(partyId: string, rawAddresses: AddressInput[]) {
      const now = Date.now();
      let seenPrimary = false;
      const addresses = rawAddresses
        .filter((a) => a.street.trim().length > 0 && a.city.trim().length > 0)
        .map((a) => {
          const isPrimary = a.isPrimary && !seenPrimary;
          if (isPrimary) seenPrimary = true;
          return { ...a, isPrimary };
        });
      if (!seenPrimary && addresses[0]) addresses[0].isPrimary = true;
      const statements: BatchItem<"sqlite">[] = [
        db
          .delete(dirPartyAddresses)
          .where(and(eq(dirPartyAddresses.organizationId, organizationId), eq(dirPartyAddresses.partyId, partyId))),
        ...addresses.map((a) =>
          db.insert(dirPartyAddresses).values({
            id: a.id ?? newId("adr"),
            organizationId,
            partyId,
            label: a.label,
            street: a.street.trim(),
            postalCode: a.postalCode ?? null,
            city: a.city.trim(),
            province: a.province ?? null,
            country: a.country.trim() || "IT",
            isPrimary: a.isPrimary,
            createdAt: now,
            updatedAt: now,
          }),
        ),
      ];
      await runBatch(statements);
      return listPartyAddresses(partyId);
    },

    listPartyIdentifiers,
    async replacePartyIdentifiers(partyId: string, rawIdentifiers: IdentifierInput[]) {
      const now = Date.now();
      const identifiers = rawIdentifiers
        .filter((i) => i.value.trim().length > 0)
        .map((i) => ({
          ...i,
          value: i.kind === "codice_fiscale" || i.kind === "vat_number" ? i.value.trim().toUpperCase() : i.value.trim(),
        }));
      const statements: BatchItem<"sqlite">[] = [
        db
          .delete(dirPartyIdentifiers)
          .where(and(eq(dirPartyIdentifiers.organizationId, organizationId), eq(dirPartyIdentifiers.partyId, partyId))),
        ...identifiers.map((i) =>
          db.insert(dirPartyIdentifiers).values({
            id: i.id ?? newId("pid"),
            organizationId,
            partyId,
            kind: i.kind,
            value: i.value,
            issuer: i.issuer ?? null,
            issuedOn: i.issuedOn ?? null,
            expiresOn: i.expiresOn ?? null,
            isPrimary: i.isPrimary,
            createdAt: now,
            updatedAt: now,
          }),
        ),
      ];
      await runBatch(statements);
      return listPartyIdentifiers(partyId);
    },

    listPartyConsents,
    async upsertPartyConsents(
      partyId: string,
      consents: { purposeCode: string; granted: boolean }[],
      meta: { source: "join_form" | "portal" | "staff" | "import"; noticeVersion?: string | null; updatedAt: number },
    ) {
      if (consents.length > 0) {
        const statements: BatchItem<"sqlite">[] = consents.map((c) =>
          db
            .insert(dirPartyConsents)
            .values({
              id: newId("cns"),
              organizationId,
              partyId,
              purposeCode: c.purposeCode,
              granted: c.granted,
              source: meta.source,
              noticeVersion: meta.noticeVersion ?? null,
              updatedAt: meta.updatedAt,
            })
            .onConflictDoUpdate({
              target: [dirPartyConsents.organizationId, dirPartyConsents.partyId, dirPartyConsents.purposeCode],
              set: {
                granted: c.granted,
                source: meta.source,
                ...(meta.noticeVersion !== undefined ? { noticeVersion: meta.noticeVersion } : {}),
                updatedAt: meta.updatedAt,
              },
            }),
        );
        await runBatch(statements);
      }
      return listPartyConsents(partyId);
    },

    async getMemberRecord(partyId: string) {
      const row = await db
        .select({
          partyId: memMemberRecords.partyId,
          guardianName: memMemberRecords.guardianName,
          initiative: memMemberRecords.initiative,
          statuteAcceptedAt: memMemberRecords.statuteAcceptedAt,
          privacyNoticeVersion: memMemberRecords.privacyNoticeVersion,
        })
        .from(memMemberRecords)
        .where(and(eq(memMemberRecords.organizationId, organizationId), eq(memMemberRecords.partyId, partyId)))
        .get();
      return row ?? null;
    },

    listMemberRecords: () =>
      db
        .select({
          partyId: memMemberRecords.partyId,
          guardianName: memMemberRecords.guardianName,
          initiative: memMemberRecords.initiative,
          statuteAcceptedAt: memMemberRecords.statuteAcceptedAt,
          privacyNoticeVersion: memMemberRecords.privacyNoticeVersion,
        })
        .from(memMemberRecords)
        .where(eq(memMemberRecords.organizationId, organizationId)),

    async upsertMemberRecord(
      partyId: string,
      values: Partial<{
        guardianName: string | null;
        initiative: string | null;
        statuteAcceptedAt: number | null;
        privacyNoticeVersion: string | null;
      }>,
    ) {
      const now = Date.now();
      const row = await db
        .insert(memMemberRecords)
        .values({ partyId, organizationId, ...values, updatedAt: now })
        .onConflictDoUpdate({
          target: memMemberRecords.partyId,
          set: { ...values, updatedAt: now },
        })
        .returning()
        .get();
      const { organizationId: _o, updatedAt: _u, ...rest } = row;
      return rest;
    },

    listSegments: async () =>
      (
        await db
          .select()
          .from(crmSegments)
          .where(eq(crmSegments.organizationId, organizationId))
          .orderBy(asc(crmSegments.name))
      ).map(toSegmentRow),

    async getSegment(id: string) {
      const row = await db
        .select()
        .from(crmSegments)
        .where(and(eq(crmSegments.organizationId, organizationId), eq(crmSegments.id, id)))
        .get();
      return row ? toSegmentRow(row) : null;
    },

    async saveSegment(values: SegmentValues) {
      const now = Date.now();
      const payload = {
        name: values.name.trim(),
        description: values.description ?? null,
        matchMode: values.matchMode,
        rulesJson: JSON.stringify(values.rules),
        updatedAt: now,
      };
      const row = values.id
        ? await db
            .update(crmSegments)
            .set(payload)
            .where(and(eq(crmSegments.organizationId, organizationId), eq(crmSegments.id, values.id)))
            .returning()
            .get()
        : await db
            .insert(crmSegments)
            .values({
              ...payload,
              id: newId("seg"),
              organizationId,
              createdByUserId: values.createdByUserId,
              createdAt: now,
            })
            .returning()
            .get();
      if (!row) throw new Error("Segment not found");
      return toSegmentRow(row);
    },

    async deleteSegment(id: string) {
      const deleted = await db
        .delete(crmSegments)
        .where(and(eq(crmSegments.organizationId, organizationId), eq(crmSegments.id, id)))
        .returning({ id: crmSegments.id });
      return deleted.length > 0;
    },

    listAllEnrollments: () =>
      db
        .select({
          partyId: crsEnrollments.partyId,
          courseId: crsCourses.id,
          courseName: crsCourses.name,
          templateId: crsCourses.templateId,
          templateCode: crsCourseTemplates.code,
          startDate: crsCourses.startDate,
          createdAt: crsEnrollments.createdAt,
        })
        .from(crsEnrollments)
        .innerJoin(crsCourses, eq(crsCourses.id, crsEnrollments.courseId))
        .leftJoin(crsCourseTemplates, eq(crsCourseTemplates.id, crsCourses.templateId))
        .where(and(eq(crsEnrollments.organizationId, organizationId), eq(crsEnrollments.status, "active"))),
  };
}
