import { z } from "zod";
import type { BookkeepingRepo, OrgProfilePort, PartyDirectoryPort } from "../bookkeeping/ports.ts";
import type { createBookkeepingService } from "../bookkeeping/service.ts";
import { todayInTimeZone } from "../bookkeeping/types.ts";
import type { DirectoryAdminPort, PartyDetails } from "../directory/ports.ts";
import { ConflictError, NotFoundError, ValidationError } from "../errors.ts";
import type { EmailPort, StoragePort, WaitUntilFn } from "../ports.ts";
import { type Actor, authorize, can } from "../rbac.ts";
import { certificateDates, membershipScope } from "./cards.ts";
import { MEDICAL_CERT_KINDS, type MEDICAL_CERT_STATUSES, type MembershipRepo } from "./types.ts";

/** Its issue date, its last day, or both: capp keeps the dates, the club keeps the paper. */
export const medicalCertInput = z.strictObject({
  partyId: z.string().min(1).max(64),
  kind: z.enum(MEDICAL_CERT_KINDS).default("non_agonistico"),
  issuedOn: z.iso.date().optional(),
  expiresOn: z.iso.date().optional(),
});

export const medicalCertReviewInput = z.object({
  certId: z.string().min(1).max(64),
  decision: z.enum(["approved", "rejected"]),
  issuedOn: z.iso.date().optional(),
  expiresOn: z.iso.date().optional(),
  kind: z.enum(MEDICAL_CERT_KINDS).optional(),
  rejectionReason: z.string().trim().max(500).optional(),
});

export const cardTypeCreateInput = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/, "Code must be uppercase letters, numbers, dashes or underscores"),
  name: z.string().trim().min(1).max(120),
  description: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null)),
  isBase: z.boolean().default(false),
  requiresMedicalCert: z.boolean().default(false),
  requestable: z.boolean().default(true),
  federationPartyCode: z
    .string()
    .trim()
    .max(32)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null)),
  periodEndMonth: z.number().int().min(1).max(12).default(12),
  periodEndDay: z.number().int().min(1).max(31).default(31),
  graceDays: z.number().int().min(0).max(90).default(0),
  sortOrder: z.number().int().min(0).max(9999).default(10),
  active: z.boolean().default(true),
});

export const cardTypePatchInput = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  isBase: z.boolean().optional(),
  requiresMedicalCert: z.boolean().optional(),
  requestable: z.boolean().optional(),
  federationPartyCode: z
    .string()
    .trim()
    .max(32)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  periodEndMonth: z.number().int().min(1).max(12).optional(),
  periodEndDay: z.number().int().min(1).max(31).optional(),
  graceDays: z.number().int().min(0).max(90).optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  active: z.boolean().optional(),
});

type Message = { subject: string; text: string; html: string };

export interface MembershipEmails {
  /** Written in the language of whoever signs in with `to`, if anyone does. */
  medicalCertReviewed(input: {
    to: string;
    orgName: string;
    decision: "approved" | "rejected";
    expiresOn?: string | undefined;
    reason?: string | undefined;
    url: string;
  }): Message | Promise<Message>;
}

export function createMembershipService(deps: {
  actor: Actor;
  repo: MembershipRepo;
  directory: PartyDirectoryPort & {
    getPartyDetails(
      partyId: string,
    ): Promise<Pick<PartyDetails, "id" | "kind" | "userId" | "memberRole" | "email" | "displayName"> | null>;
  } & Pick<
      DirectoryAdminPort,
      "listPeople" | "listPendingInvitations" | "listPartyGrants" | "listPersonFiles" | "erasePerson"
    >;
  storage: StoragePort;
  profile: OrgProfilePort;
  bookkeeping?: Pick<BookkeepingRepo, "findOperation">;
  submit?: ReturnType<typeof createBookkeepingService>["submit"];
  email: EmailPort;
  waitUntil: WaitUntilFn;
  appUrl: string;
  orgSlug: string;
  emails: MembershipEmails;
  newId: (prefix: string) => string;
  now?: () => number;
}) {
  const { actor, repo, directory, storage, newId } = deps;
  const { now, organization, ownedBy } = membershipScope(actor.organizationId, deps.now);

  /** A person's file as the policy sees it: the caller's own when they act for that person. */
  const heldBy = async (partyId: string) => {
    const people = await directory.listPeople(actor.userId);
    return ownedBy(people.some(({ id }) => id === partyId) ? actor.userId : null);
  };

  const today = async () => todayInTimeZone((await deps.profile.getProfile()).timeZone, now());

  return {
    async listCardTypes() {
      return repo.listCardTypes();
    },

    async createCardType(input: z.output<typeof cardTypeCreateInput>) {
      authorize(actor, "membership:manage", organization);
      const existing = await repo.listCardTypes(false);
      if (existing.some((c) => c.code === input.code)) {
        throw new ConflictError(`Card type "${input.code}" already exists`);
      }
      if (input.federationPartyCode && !(await directory.getPartyByCode(input.federationPartyCode))) {
        throw new ValidationError(`Unknown federation party code "${input.federationPartyCode}"`);
      }
      return repo.insertCardType({ id: newId("crd"), ...input });
    },

    async updateCardType(input: z.output<typeof cardTypePatchInput>) {
      authorize(actor, "membership:manage", organization);
      const { code, ...rawPatch } = input;
      if (rawPatch.federationPartyCode && !(await directory.getPartyByCode(rawPatch.federationPartyCode))) {
        throw new ValidationError(`Unknown federation party code "${rawPatch.federationPartyCode}"`);
      }
      const patch = Object.fromEntries(Object.entries(rawPatch).filter(([, v]) => v !== undefined)) as Parameters<
        MembershipRepo["updateCardType"]
      >[1];
      const updated = await repo.updateCardType(code, patch);
      if (!updated) throw new NotFoundError(`Card type "${code}" not found`);
      return updated;
    },

    async deleteCardType(code: string) {
      authorize(actor, "membership:manage", organization);
      const used = await repo.countMembershipsByCardType(code);
      if (used > 0) {
        throw new ConflictError(`Card type "${code}" has recorded memberships; deactivate it instead`);
      }
      if (!(await repo.deleteCardType(code))) {
        throw new NotFoundError(`Card type "${code}" not found`);
      }
    },

    async listPendingPaymentCards() {
      authorize(actor, "membership:manage", organization);
      return repo.listPendingPaymentCards();
    },

    async listFederationCards(status: "to_issue" | "issued" | "all" = "to_issue") {
      authorize(actor, "membership:manage", organization);
      return repo.listFederationCards({ status });
    },

    async markCardIssued(input: {
      membershipId: string;
      externalCardNumber: string;
      issuancePriceCode?: string | undefined;
      date?: string | undefined;
    }) {
      authorize(actor, "membership:manage", organization);
      const number = input.externalCardNumber.trim();
      if (!number) throw new ValidationError("Card number is required");
      const current = await repo.getMembershipById(input.membershipId);
      if (current?.status !== "active" || current.federationStatus === "not_applicable") {
        throw new NotFoundError("Active federation card not found");
      }
      // Updating a card number typo after issuance never accrues a second payable.
      if (current.federationStatus === "issued" || !input.issuancePriceCode || !deps.submit || !deps.bookkeeping) {
        const updated = await repo.markCardIssued(input.membershipId, number, now());
        if (!updated) throw new NotFoundError("Active federation card not found");
        return updated;
      }
      const cardType = (await repo.listCardTypes(false)).find((c) => c.code === current.cardType);
      const federationCode = cardType?.federationPartyCode;
      if (!federationCode) throw new ValidationError("Card type has no federation configured");
      const federation = await directory.getPartyByCode(federationCode);
      if (!federation) throw new NotFoundError(`Federation "${federationCode}" not found`);
      const date = input.date ?? (await today());
      // One key per issue, so asking twice never owes twice; after a voided one, the next key follows from it.
      let idempotencyKey = `issue_card_${input.membershipId}`;
      let earlier = await deps.bookkeeping.findOperation({ idempotencyKey });
      while (earlier?.status === "voided") {
        idempotencyKey = `issue_card_${earlier.id}`;
        earlier = await deps.bookkeeping.findOperation({ idempotencyKey });
      }
      await deps.submit({
        recipeId: "issue_federation_card",
        idempotencyKey,
        input: {
          party: current.partyId,
          federation: federation.id,
          date,
          membershipId: input.membershipId,
          issuancePrice: input.issuancePriceCode,
          externalCardNumber: number,
        },
      });
      const updated = await repo.getMembershipById(input.membershipId);
      if (!updated) throw new NotFoundError("Active federation card not found");
      return updated;
    },

    async removeImportedCard(membershipId: string) {
      authorize(actor, "membership:manage", organization);
      if (!(await repo.voidImportedCard(membershipId))) {
        throw new NotFoundError("No imported card here: one that was sold goes when its operation is cancelled");
      }
    },

    // ── Medical certificates ──

    async listMedicalCerts(filter: {
      status?: (typeof MEDICAL_CERT_STATUSES)[number] | undefined;
      partyId?: string | undefined;
    }) {
      authorize(actor, "medical_cert:review", organization);
      const certs = await repo.listMedicalCerts({
        ...(filter.status && { status: filter.status }),
        ...(filter.partyId && { partyId: filter.partyId }),
      });
      return certs.map((cert) => ({
        id: cert.id,
        partyId: cert.partyId,
        partyDisplayName: cert.partyDisplayName,
        partyEmail: cert.partyEmail,
        kind: cert.kind,
        issuedOn: cert.issuedOn,
        expiresOn: cert.expiresOn,
        fileName: cert.fileName,
        fileMimeType: cert.fileMimeType,
        status: cert.status,
        reviewedAt: cert.reviewedAt,
        rejectionReason: cert.rejectionReason,
        createdAt: cert.createdAt,
      }));
    },

    /** The dates of a certificate: good at once from an officer, who saw the paper; anyone else's wait for one. */
    async recordMedicalCertificate(input: z.output<typeof medicalCertInput>) {
      const party = await directory.getPartyDetails(input.partyId);
      if (!party) throw new NotFoundError("Party not found");
      authorize(actor, "medical_cert:record", await heldBy(party.id));
      const seen = can(actor, "medical_cert:review", organization);
      const { fileStorageKey: _, ...view } = await repo.insertMedicalCert({
        id: newId("med"),
        partyId: party.id,
        kind: input.kind,
        ...certificateDates(input, await today()),
        ...(seen
          ? { status: "approved", reviewedByUserId: actor.userId, reviewedAt: now() }
          : { status: "pending_review" }),
      });
      return view;
    },

    async downloadMedicalCertificate(certId: string): Promise<File> {
      const cert = await repo.getMedicalCertById(certId);
      if (!cert) throw new NotFoundError("Medical certificate not found");
      const party = await directory.getPartyDetails(cert.partyId);
      if (!party) throw new NotFoundError("Party not found");
      // Strictly GDPR Art. 9 gated: only owner, admin, the member themselves, or who acts for them.
      authorize(actor, "medical_cert:read", await heldBy(party.id));
      const obj = cert.fileStorageKey ? await storage.get(cert.fileStorageKey) : null;
      if (!obj) throw new NotFoundError("Certificate file not found in storage");
      const buf = await new Response(obj.body).arrayBuffer();
      return new File([buf], cert.fileName ?? "medical-certificate", {
        type: cert.fileMimeType ?? "application/octet-stream",
      });
    },

    async reviewMedicalCertificate(input: z.output<typeof medicalCertReviewInput>) {
      authorize(actor, "medical_cert:review", organization);
      const cert = await repo.getMedicalCertById(input.certId);
      if (!cert) throw new NotFoundError("Medical certificate not found");
      if (input.decision === "rejected" && !input.rejectionReason?.trim()) {
        throw new ValidationError("Please provide a reason when rejecting a medical certificate");
      }
      // Another issue date moves the last day with it, unless that is given too. A refusal changes no date.
      const reissued = input.issuedOn !== undefined && input.issuedOn !== cert.issuedOn;
      const dates =
        input.decision === "approved"
          ? certificateDates(
              {
                issuedOn: input.issuedOn ?? cert.issuedOn,
                expiresOn: input.expiresOn ?? (reissued ? null : cert.expiresOn),
              },
              await today(),
            )
          : {};
      const updated = await repo.updateMedicalCert(cert.id, {
        status: input.decision,
        ...dates,
        kind: input.kind ?? cert.kind,
        reviewedByUserId: actor.userId,
        reviewedAt: now(),
        rejectionReason: input.decision === "rejected" ? (input.rejectionReason?.trim() ?? null) : null,
      });
      if (!updated) throw new NotFoundError("Medical certificate not found");
      const [party, orgProfile] = await Promise.all([
        directory.getPartyDetails(cert.partyId),
        deps.profile.getProfile(),
      ]);
      if (party?.email) {
        const msg = await deps.emails.medicalCertReviewed({
          to: party.email,
          orgName: orgProfile.legalName,
          decision: input.decision,
          expiresOn: input.decision === "approved" ? updated.expiresOn : undefined,
          reason: updated.rejectionReason ?? undefined,
          url: `${deps.appUrl}/org/${deps.orgSlug}/me?person=${party.id}`,
        });
        deps.waitUntil(
          deps.email
            .send({ to: party.email, ...msg })
            .catch((error) => console.error("Sending medical cert email failed", String(error))),
        );
      }
      const { fileStorageKey: _, ...view } = updated;
      return view;
    },

    async deleteMedicalCertificate(certId: string) {
      authorize(actor, "medical_cert:review", organization);
      const cert = await repo.getMedicalCertById(certId);
      if (!cert) throw new NotFoundError("Medical certificate not found");
      // The file first: while the row is there, a delete that failed halfway can be tried again.
      if (cert.fileStorageKey) await storage.delete(cert.fileStorageKey);
      await repo.deleteMedicalCert(cert);
    },

    /**
     * Erases what the club keeps about a person and has no duty to keep: how to reach them, birth
     * data, notes, consents, certificates, join requests. Their name and tax code stay, with the
     * accounts, cards and receipts that name them.
     */
    async erasePerson(partyId: string) {
      authorize(actor, "directory:party:manage", organization);
      const party = await directory.getPartyDetails(partyId);
      if (!party) throw new NotFoundError("Party not found");
      if (party.kind !== "person") throw new ValidationError("Only a person's data can be erased");
      const [invitations, grants] = await Promise.all([
        directory.listPendingInvitations(party.id),
        directory.listPartyGrants(party.id),
      ]);
      // Whoever still signs in for them would only fill it all in again.
      if (party.memberRole || invitations.length > 0 || grants.length > 0) {
        throw new ConflictError("Take away every access to this person's area first");
      }
      const files = await directory.listPersonFiles(party.id);
      if (files.length > 0) await storage.delete(files);
      await directory.erasePerson(party.id);
    },
  };
}
