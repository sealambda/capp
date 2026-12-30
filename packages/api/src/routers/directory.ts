import {
  CONSENT_CHANNELS,
  CONSENT_SOURCES,
  CONTACT_CHANNELS,
  parseOrgProfile,
  partyInput,
  partyListFilter,
  partyPatch,
  staffRole,
  todayInTimeZone,
  XLSX_MIME,
} from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { download, downloadOutput } from "./download.ts";
import { createServices } from "./services.ts";

const tags = ["Directory"];
const id = z.string().min(1).max(64);
const cents = z.number().int();
const kind = z.enum(["person", "organization"]);
const partyOutput = z.object({
  id: z.string(),
  kind,
  displayName: z.string(),
  birthYear: z.number().nullable(),
  tags: z.array(z.string()),
});
const candidatesOutput = z.object({
  status: z.enum(["exact", "ambiguous", "not_found"]),
  candidates: z.array(partyOutput.extend({ isActiveMember: z.boolean(), lastActivityDate: z.string().nullable() })),
});
const access = z.discriminatedUnion("status", [
  z.object({ status: z.literal("none") }),
  z.object({ status: z.literal("invited"), email: z.string(), role: z.string(), expiresAt: z.string() }),
  z.object({ status: z.literal("active"), role: z.string() }),
]);
const balances = z.object({
  receivableDueCents: cents,
  receivableInstitutionalCents: cents,
  receivableCommercialCents: cents,
  payableDueCents: cents,
  payableByAccount: z.record(z.string(), cents),
  depositsHeldCents: cents,
  netPositionCents: cents,
  nettableInstructorCents: cents,
});
const contacts = {
  email: z.string().nullable(),
  phone: z.string().nullable(),
  vatNumber: z.string().nullable(),
  active: z.boolean(),
};
const partyRef = orgInput.extend({ id });

const directory = orgProcedure.use(({ context, next }) =>
  next({ context: { directory: createServices(context).directory } }),
);

// Over REST it arrives as a query string.
const listFilter = orgInput.extend({
  ...partyListFilter.shape,
  includeArchived: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")])
    .default(false),
});

const medicalCertSummaryOutput = z.object({
  valid: z.boolean(),
  status: z.enum(["valid", "expiring_soon", "expired", "pending_review", "rejected", "missing"]),
  expiresOn: z.string().nullable(),
  latestCertId: z.string().nullable(),
});

const membershipStatusOutput = z.enum(["pending_payment", "active", "voided"]);
const federationStatusOutput = z.enum(["not_applicable", "to_issue", "issued"]);

export const directoryRouter = {
  /** Who does this name refer to? `ambiguous` means: ask, do not guess. */
  resolveParty: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/parties/resolve", tags })
    .input(orgInput.extend({ query: z.string().max(120).default(""), filterTag: z.string().max(32).optional() }))
    .output(candidatesOutput)
    .handler(({ context, input }) => context.directory.resolveParty(input)),
  /** The address book, with every party's balances; an instructor gets their own row only. */
  listParties: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/parties", tags })
    .input(listFilter)
    .output(
      z.array(
        z.object({
          id: z.string(),
          kind,
          displayName: z.string(),
          tags: z.array(z.string()),
          crmTags: z.array(z.string()),
          ...contacts,
          membership: z
            .object({
              seasonYear: z.number(),
              cardType: z.string(),
              cardTypes: z.array(z.string()),
              validTo: z.string(),
              graceUntil: z.string(),
              status: membershipStatusOutput,
              current: z.boolean(),
              pendingPayment: z.boolean(),
            })
            .nullable(),
          medicalCert: medicalCertSummaryOutput,
          access,
          balances,
        }),
      ),
    )
    .handler(({ context, input }) => context.directory.listParties(input)),
  /** The address book as filtered, with every balance, as a spreadsheet. */
  exportExcel: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/exports/xlsx", tags, outputStructure: "detailed" })
    .input(listFilter)
    .output(downloadOutput)
    .handler(async ({ context, input }) => {
      const bytes = await context.directory.exportParties(input);
      const { timeZone } = parseOrgProfile(await context.tenantDb.organization());
      const name = `${input.orgSlug}-rubrica-saldi-${todayInTimeZone(timeZone)}.xlsx`;
      return download(new File([bytes], name, { type: XLSX_MIME }));
    }),
  getParty: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/parties/{id}", tags })
    .input(partyRef)
    .output(partyOutput)
    .handler(({ context, input }) => context.directory.getParty(input.id)),
  /** Details, membership cards, courses and dashboard access of one party. */
  getPartyProfile: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/parties/{id}/profile", tags })
    .input(partyRef)
    .output(
      partyOutput.extend({
        ...contacts,
        code: z.string().nullable(),
        firstName: z.string().nullable(),
        lastName: z.string().nullable(),
        birthDate: z.string().nullable(),
        birthPlace: z.string().nullable(),
        birthProvince: z.string().nullable(),
        taxCode: z.string().nullable(),
        notes: z.string().nullable(),
        crmTags: z.array(z.string()),
        loginEmail: z.string().nullable(),
        linked: z.boolean(),
        contacts: z.array(
          z.object({
            id: z.string(),
            partyId: z.string(),
            channel: z.enum(CONTACT_CHANNELS),
            value: z.string(),
            label: z.string(),
            isPreferred: z.boolean(),
          }),
        ),
        addresses: z.array(
          z.object({
            id: z.string(),
            partyId: z.string(),
            label: z.string(),
            street: z.string(),
            postalCode: z.string().nullable(),
            city: z.string(),
            province: z.string().nullable(),
            country: z.string(),
            isPrimary: z.boolean(),
          }),
        ),
        identifiers: z.array(
          z.object({
            id: z.string(),
            partyId: z.string(),
            kind: z.string(),
            value: z.string(),
            issuer: z.string().nullable(),
            issuedOn: z.string().nullable(),
            expiresOn: z.string().nullable(),
            isPrimary: z.boolean(),
          }),
        ),
        consents: z.array(
          z.object({
            id: z.string(),
            partyId: z.string(),
            purposeCode: z.string(),
            granted: z.boolean(),
            source: z.enum(CONSENT_SOURCES),
            noticeVersion: z.string().nullable(),
            updatedAt: z.number(),
          }),
        ),
        consentPurposes: z.array(
          z.object({
            id: z.string(),
            code: z.string(),
            name: z.string(),
            description: z.string().nullable(),
            channel: z.enum(CONSENT_CHANNELS),
            showOnJoinForm: z.boolean(),
            showInPortal: z.boolean(),
            sortOrder: z.number(),
            active: z.boolean(),
          }),
        ),
        memberRecord: z
          .object({
            partyId: z.string(),
            guardianName: z.string().nullable(),
            initiative: z.string().nullable(),
            statuteAcceptedAt: z.number().nullable(),
            privacyNoticeVersion: z.string().nullable(),
          })
          .nullable(),
        memberships: z.array(
          z.object({
            id: z.string(),
            seasonYear: z.number(),
            cardType: z.string(),
            validFrom: z.string(),
            validTo: z.string(),
            graceUntil: z.string(),
            status: membershipStatusOutput,
            federationStatus: federationStatusOutput,
            externalCardNumber: z.string().nullable(),
            issuedAt: z.number().nullable(),
            sourceOperationId: z.string().nullable(),
          }),
        ),
        medicalCert: medicalCertSummaryOutput,
        enrollments: z.array(
          z.object({
            id: z.string(),
            courseId: z.string(),
            courseName: z.string(),
            startDate: z.string().nullable(),
            variant: z.string().nullable(),
            variantName: z.string().nullable(),
            priceCents: cents.nullable(),
            sourceOperationId: z.string().nullable(),
          }),
        ),
        /** Outings a course already paid for, and not used yet. */
        outingsLeft: z.number().int(),
        outingBalances: z.array(
          z.object({
            bucket: z.string(),
            granted: z.number().int(),
            used: z.number().int(),
            revoked: z.number().int(),
            remaining: z.number().int(),
            grants: z.array(
              z.object({
                courseId: z.string().nullable(),
                courseName: z.string().nullable(),
                enrollmentId: z.string().nullable(),
                granted: z.number().int(),
                used: z.number().int(),
                revoked: z.number().int(),
                remaining: z.number().int(),
                unitValueCents: z.number().int().nullable(),
              }),
            ),
          }),
        ),
        access,
        /** Who else acts for them in the personal area. */
        grants: z.array(
          z.object({ email: z.string(), name: z.string().nullable(), status: z.enum(["active", "invited"]) }),
        ),
      }),
    )
    .handler(({ context, input }) => context.directory.getPartyProfile(input.id)),
  createParty: directory
    .route({ method: "POST", path: "/orgs/{orgSlug}/directory/parties", successStatus: 201, tags })
    .input(orgInput.extend(partyInput.shape))
    .output(partyOutput)
    .handler(({ context, input }) => context.directory.createParty(input)),
  updateParty: directory
    .route({ method: "PATCH", path: "/orgs/{orgSlug}/directory/parties/{id}", tags })
    .input(partyRef.extend(partyPatch.shape))
    .output(partyOutput)
    .handler(({ context, input: { orgSlug: _, id: partyId, ...patch } }) =>
      context.directory.updateParty(partyId, patch),
    ),

  /** Invites the person to the dashboard; accepting links their new login to them. */
  inviteStaff: directory
    .route({ method: "POST", path: "/orgs/{orgSlug}/directory/parties/{id}/invite", tags })
    .input(partyRef.extend({ email: z.email(), role: staffRole }))
    .output(z.object({ invitationId: z.string() }))
    .handler(({ context, input }) => context.directory.inviteStaff(input.id, input)),
  resendStaffInvite: directory
    .route({ method: "POST", path: "/orgs/{orgSlug}/directory/parties/{id}/invite/resend", tags })
    .input(partyRef)
    .output(z.object({ invitationId: z.string() }))
    .handler(({ context, input }) => context.directory.resendStaffInvite(input.id)),
  cancelStaffInvite: directory
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/directory/parties/{id}/invite", tags })
    .input(partyRef)
    .output(z.void())
    .handler(({ context, input }) => context.directory.cancelStaffInvite(input.id)),
  /** Links a login that is already a member of the organization. */
  linkExistingUser: directory
    .route({ method: "POST", path: "/orgs/{orgSlug}/directory/parties/{id}/link-user", tags })
    .input(partyRef.extend({ email: z.email() }))
    .output(z.void())
    .handler(({ context, input }) => context.directory.linkExistingUser(input.id, input.email)),
  /** Undoes a wrong link: the login keeps its place in the organization. */
  unlinkUser: directory
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/directory/parties/{id}/link-user", tags })
    .input(partyRef)
    .output(z.void())
    .handler(({ context, input }) => context.directory.unlinkUser(input.id)),
  /** Lets another login act for the person in the personal area, inviting it when it is new here. */
  grantAccess: directory
    .route({ method: "POST", path: "/orgs/{orgSlug}/directory/parties/{id}/grants", tags })
    .input(partyRef.extend({ email: z.email() }))
    .output(z.void())
    .handler(({ context, input }) => context.directory.grantAccess(input.id, input.email)),
  revokeGrant: directory
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/directory/parties/{id}/grants", tags })
    .input(partyRef.extend({ email: z.email() }))
    .output(z.void())
    .handler(({ context, input }) => context.directory.revokeGrant(input.id, input.email)),
  updateStaffRole: directory
    .route({ method: "PATCH", path: "/orgs/{orgSlug}/directory/parties/{id}/access", tags })
    .input(partyRef.extend({ role: staffRole }))
    .output(z.void())
    .handler(({ context, input }) => context.directory.updateStaffRole(input.id, input.role)),
  /** Removes the login from the organization; the party and its history stay. */
  revokeStaffAccess: directory
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/directory/parties/{id}/access", tags })
    .input(partyRef)
    .output(z.void())
    .handler(({ context, input }) => context.directory.revokeStaffAccess(input.id)),

  /** Annual instructor compliance tracking (status flags only; no PDF generation yet). */
  getInstructorCompliance: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/parties/{id}/compliance/{seasonYear}", tags })
    .input(partyRef.extend({ seasonYear: z.coerce.number().int().min(2000).max(2100) }))
    .output(
      z.object({
        id: z.string().nullable(),
        partyId: z.string(),
        seasonYear: z.number().int(),
        rasdRegistered: z.boolean(),
        rasdRegisteredAt: z.number().nullable(),
        collaborationAgreementStatus: z.enum(["missing", "pending_signature", "signed"]),
        collaborationAgreementSignedAt: z.number().nullable(),
        trainingCardStatus: z.enum(["not_due", "to_issue", "issued"]),
        trainingCardMembershipId: z.string().nullable(),
        compensationDeclarationStatus: z.enum(["missing", "received"]),
        notes: z.string().nullable(),
        updatedAt: z.number().nullable(),
      }),
    )
    .handler(({ context, input }) => context.directory.getInstructorCompliance(input.id, input.seasonYear)),

  listInstructorCompliance: directory
    .route({ method: "GET", path: "/orgs/{orgSlug}/directory/instructor-compliance", tags })
    .input(orgInput.extend({ seasonYear: z.coerce.number().int().min(2000).max(2100) }))
    .output(
      z.array(
        z.object({
          id: z.string(),
          partyId: z.string(),
          seasonYear: z.number().int(),
          rasdRegistered: z.boolean(),
          rasdRegisteredAt: z.number().nullable(),
          collaborationAgreementStatus: z.enum(["missing", "pending_signature", "signed"]),
          collaborationAgreementSignedAt: z.number().nullable(),
          trainingCardStatus: z.enum(["not_due", "to_issue", "issued"]),
          trainingCardMembershipId: z.string().nullable(),
          compensationDeclarationStatus: z.enum(["missing", "received"]),
          notes: z.string().nullable(),
          updatedAt: z.number(),
        }),
      ),
    )
    .handler(({ context, input }) => context.directory.listInstructorCompliance(input.seasonYear)),

  updateInstructorCompliance: directory
    .route({ method: "PUT", path: "/orgs/{orgSlug}/directory/parties/{id}/compliance/{seasonYear}", tags })
    .input(
      partyRef.extend({
        seasonYear: z.coerce.number().int().min(2000).max(2100),
        rasdRegistered: z.boolean(),
        collaborationAgreementStatus: z.enum(["missing", "pending_signature", "signed"]),
        trainingCardStatus: z.enum(["not_due", "to_issue", "issued"]),
        trainingCardMembershipId: z.string().min(1).max(64).nullable().default(null),
        compensationDeclarationStatus: z.enum(["missing", "received"]),
        notes: z.string().trim().max(1000).nullable().default(null),
      }),
    )
    .output(
      z.object({
        id: z.string(),
        partyId: z.string(),
        seasonYear: z.number().int(),
        rasdRegistered: z.boolean(),
        rasdRegisteredAt: z.number().nullable(),
        collaborationAgreementStatus: z.enum(["missing", "pending_signature", "signed"]),
        collaborationAgreementSignedAt: z.number().nullable(),
        trainingCardStatus: z.enum(["not_due", "to_issue", "issued"]),
        trainingCardMembershipId: z.string().nullable(),
        compensationDeclarationStatus: z.enum(["missing", "received"]),
        notes: z.string().nullable(),
        updatedAt: z.number(),
      }),
    )
    .handler(({ context, input: { orgSlug: _, id: partyId, ...payload } }) =>
      context.directory.updateInstructorCompliance({ partyId, ...payload }),
    ),
};
