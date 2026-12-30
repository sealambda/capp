import {
  apiKeyCreateInput,
  approveRequestInput,
  authorize,
  cardTypeCreateInput,
  cardTypePatchInput,
  clubSettingsInput,
  createTenantStorage,
  getOrgJoinOfferings,
  importBalancesInput,
  importPeopleInput,
  joinRequestPayloadSchema,
  MEDICAL_CERT_STATUSES,
  medicalCertInput,
  medicalCertReviewInput,
  NotFoundError,
  parseOrgProfile,
  rejectRequestInput,
  submitMembershipRequest,
  TooManyRequestsError,
} from "@capp/core";
import { countHit, createTenantDb, findOrganizationBySlug, newId, setBookkeepingSettings } from "@capp/db";
import { getLocale } from "@capp/i18n";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import { orgInput, orgOrApiKeyProcedure, orgProcedure, publicProcedure } from "../procedures.ts";
import { download, downloadOutput } from "./download.ts";
import { buildRequestEmails, createMembershipServicesForOrg, createServices } from "./services.ts";

const tags = ["Memberships"];
const id = z.string().min(1).max(64);
const HOUR = 60 * 60_000;

/**
 * Anyone can post the public join form, and every request stores a file of up to 5 MB and emails the address
 * it names: a few per address, a room full of people per network.
 */
// shortcut: counted per address and per network, add a Turnstile check when bots rotate both.
async function limitJoinRequests({ db, headers }: Pick<AppContext, "db" | "headers">, email: string) {
  const ip = headers.get("cf-connecting-ip");
  // One home or phone holds a whole /64 of IPv6 addresses.
  const network = ip?.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
  const [fromNetwork, toAddress] = await Promise.all([
    network ? countHit(db, `join:ip:${network}`, HOUR) : 0,
    countHit(db, `join:email:${email}`, HOUR),
  ]);
  if (fromNetwork > 30 || toAddress > 5) throw new TooManyRequestsError();
}

const membershipAdmin = orgProcedure.use(({ context, next }, input) => {
  const parsed = orgInput.safeParse(input);
  const orgSlug = parsed.success ? parsed.data.orgSlug : "";
  const services = createMembershipServicesForOrg({
    ...context,
    appUrl: context.env.APP_URL,
    orgSlug,
  });
  return next({ context: services });
});

export const membershipsRouter = {
  // ── Card types & tracking ──
  listCardTypes: membershipAdmin
    .route({ method: "GET", path: "/orgs/{orgSlug}/memberships/card-types", tags })
    .input(orgInput)
    .handler(({ context }) => context.membership.listCardTypes()),

  createCardType: membershipAdmin
    .route({ method: "POST", path: "/orgs/{orgSlug}/memberships/card-types", successStatus: 201, tags })
    .input(orgInput.extend(cardTypeCreateInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.membership.createCardType(payload)),

  updateCardType: membershipAdmin
    .route({ method: "PATCH", path: "/orgs/{orgSlug}/memberships/card-types/{code}", tags })
    .input(orgInput.extend(cardTypePatchInput.shape))
    .handler(({ context, input: { orgSlug: _, ...patch } }) => context.membership.updateCardType(patch)),

  deleteCardType: membershipAdmin
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/memberships/card-types/{code}", tags })
    .input(orgInput.extend({ code: id }))
    .output(z.void())
    .handler(({ context, input }) => context.membership.deleteCardType(input.code)),

  listPendingPayment: membershipAdmin
    .route({ method: "GET", path: "/orgs/{orgSlug}/memberships/pending-payment", tags })
    .input(orgInput)
    .handler(({ context }) => context.membership.listPendingPaymentCards()),

  /** For one that came with an import by mistake; a sold card goes with its operation. */
  removeImportedCard: membershipAdmin
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/memberships/cards/{membershipId}", tags })
    .input(orgInput.extend({ membershipId: id }))
    .output(z.void())
    .handler(({ context, input }) => context.membership.removeImportedCard(input.membershipId)),

  listFederationCards: membershipAdmin
    .route({ method: "GET", path: "/orgs/{orgSlug}/memberships/federation-cards", tags })
    .input(orgInput.extend({ status: z.enum(["to_issue", "issued", "all"]).default("to_issue") }))
    .handler(({ context, input }) => context.membership.listFederationCards(input.status)),

  markCardIssued: membershipAdmin
    .route({ method: "POST", path: "/orgs/{orgSlug}/memberships/cards/{membershipId}/issue", tags })
    .input(
      orgInput.extend({
        membershipId: id,
        externalCardNumber: z.string().trim().min(1).max(80),
        issuancePriceCode: z.string().trim().min(1).max(64).optional(),
        date: z.iso.date().optional(),
      }),
    )
    .handler(({ context, input }) =>
      context.membership.markCardIssued({
        membershipId: input.membershipId,
        externalCardNumber: input.externalCardNumber,
        issuancePriceCode: input.issuancePriceCode,
        date: input.date,
      }),
    ),

  // ── Medical certificates (GDPR Art. 9): people send and open their own, officers everyone's ──
  listMedicalCerts: membershipAdmin
    .route({ method: "GET", path: "/orgs/{orgSlug}/memberships/medical-certificates", tags })
    .input(orgInput.extend({ status: z.enum(MEDICAL_CERT_STATUSES).optional(), partyId: id.optional() }))
    .handler(({ context, input: { orgSlug: _, ...filter } }) => context.membership.listMedicalCerts(filter)),

  /** Its dates: certificates are kept on paper by the club, not here. */
  recordMedicalCert: membershipAdmin
    .route({ method: "POST", path: "/orgs/{orgSlug}/memberships/medical-certificates", successStatus: 201, tags })
    .input(z.strictObject({ ...orgInput.shape, ...medicalCertInput.shape }))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.membership.recordMedicalCertificate(payload)),

  downloadMedicalCert: membershipAdmin
    .route({
      method: "GET",
      path: "/orgs/{orgSlug}/memberships/medical-certificates/{certId}/file",
      tags,
      outputStructure: "detailed",
    })
    .input(orgInput.extend({ certId: id }))
    .output(downloadOutput)
    .handler(async ({ context, input }) => download(await context.membership.downloadMedicalCertificate(input.certId))),

  reviewMedicalCert: membershipAdmin
    .route({ method: "POST", path: "/orgs/{orgSlug}/memberships/medical-certificates/{certId}/review", tags })
    .input(orgInput.extend(medicalCertReviewInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.membership.reviewMedicalCertificate(payload)),

  deleteMedicalCert: membershipAdmin
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/memberships/medical-certificates/{certId}", tags })
    .input(orgInput.extend({ certId: id }))
    .output(z.void())
    .handler(({ context, input }) => context.membership.deleteMedicalCertificate(input.certId)),

  /** Everything private the club keeps about a person, files included; the accounts keep their name. */
  erasePerson: membershipAdmin
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/memberships/people/{partyId}/private-data", tags })
    .input(orgInput.extend({ partyId: id }))
    .output(z.void())
    .handler(({ context, input }) => context.membership.erasePerson(input.partyId)),

  // ── Membership requests queue ──
  listRequests: membershipAdmin
    .route({ method: "GET", path: "/orgs/{orgSlug}/memberships/requests", tags })
    .input(orgInput.extend({ status: z.enum(["submitted", "approved", "rejected", "cancelled"]).optional() }))
    .handler(({ context, input }) => context.requests.listRequests(input.status)),

  downloadRequestPdf: membershipAdmin
    .route({
      method: "GET",
      path: "/orgs/{orgSlug}/memberships/requests/{requestId}/pdf",
      tags,
      outputStructure: "detailed",
    })
    .input(orgInput.extend({ requestId: id }))
    .output(downloadOutput)
    .handler(async ({ context, input }) => download(await context.requests.downloadSignedPdf(input.requestId))),

  downloadRequestMedicalCert: membershipAdmin
    .route({
      method: "GET",
      path: "/orgs/{orgSlug}/memberships/requests/{requestId}/medical-cert",
      tags,
      outputStructure: "detailed",
    })
    .input(orgInput.extend({ requestId: id }))
    .output(downloadOutput)
    .handler(async ({ context, input }) =>
      download(await context.requests.downloadRequestMedicalCert(input.requestId)),
    ),

  approveRequest: membershipAdmin
    .route({ method: "POST", path: "/orgs/{orgSlug}/memberships/requests/{requestId}/approve", tags })
    .input(orgInput.extend(approveRequestInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.requests.approveRequest(payload)),

  rejectRequest: membershipAdmin
    .route({ method: "POST", path: "/orgs/{orgSlug}/memberships/requests/{requestId}/reject", tags })
    .input(orgInput.extend(rejectRequestInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.requests.rejectRequest(payload)),

  // ── What the club says of itself (stored in organization.metadata.bookkeeping) ──
  getClubSettings: orgProcedure
    .route({ method: "GET", path: "/orgs/{orgSlug}/settings/club", tags })
    .input(orgInput)
    .handler(async ({ context }) => {
      authorize(context.actor, "organization:update", { organizationId: context.actor.organizationId });
      const profile = parseOrgProfile(await context.tenantDb.organization());
      const { legalName, legalAddress = "", taxCode = "", vatNumber = "", bankTransfer, legalDocs } = profile;
      return {
        legalName,
        legalAddress,
        taxCode,
        vatNumber,
        bankTransfer: { iban: "", accountHolder: "", bankName: "", ...bankTransfer },
        legalDocs: { statuteUrl: "", privacyPolicyUrl: "", privacyNoticeVersion: "", ...legalDocs },
      };
    }),

  /** Changes what is given and leaves the rest, so two officers can save different settings at once. */
  updateClubSettings: orgProcedure
    .route({ method: "PATCH", path: "/orgs/{orgSlug}/settings/club", tags })
    .input(orgInput.extend(clubSettingsInput.partial().shape))
    .output(z.void())
    .handler(async ({ context, input: { orgSlug: _, legalName, legalAddress, taxCode, vatNumber, ...groups } }) => {
      authorize(context.actor, "organization:update", { organizationId: context.actor.organizationId });
      const name = (await context.tenantDb.organization())?.name;
      const emptied = (value: string | undefined) => (value === "" ? null : value);
      await setBookkeepingSettings(context.db, context.actor.organizationId, {
        ...groups,
        // The organization's own name needs no copy, which a later rename would leave behind.
        legalName: legalName === name ? null : emptied(legalName),
        legalAddress: emptied(legalAddress),
        taxCode: emptied(taxCode),
        vatNumber: emptied(vatNumber),
      });
    }),

  // ── Private scoped API keys ──
  listApiKeys: orgProcedure
    .route({ method: "GET", path: "/orgs/{orgSlug}/api-keys", tags: ["API Keys"] })
    .input(orgInput)
    .handler(({ context }) => createServices(context).apiKeys.list()),

  createApiKey: orgProcedure
    .route({ method: "POST", path: "/orgs/{orgSlug}/api-keys", successStatus: 201, tags: ["API Keys"] })
    .input(orgInput.extend(apiKeyCreateInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => createServices(context).apiKeys.create(payload)),

  revokeApiKey: orgProcedure
    .route({ method: "DELETE", path: "/orgs/{orgSlug}/api-keys/{keyId}", tags: ["API Keys"] })
    .input(orgInput.extend({ keyId: id }))
    .handler(({ context, input }) => createServices(context).apiKeys.revoke(input.keyId)),

  // ── Private REST API (Bearer capp_live_... or session cookie) for external club websites ──
  submitRequestApi: orgOrApiKeyProcedure
    .route({ method: "POST", path: "/orgs/{orgSlug}/intake/membership-requests", successStatus: 202, tags: ["Intake"] })
    .input(
      orgInput.extend({
        idempotencyKey: z.string().min(8).max(128).optional(),
        payload: joinRequestPayloadSchema,
      }),
    )
    .handler(async ({ context, input }) => {
      authorize(context.actor, "membership:request:create", { organizationId: context.actor.organizationId });
      const profile = { getProfile: async () => parseOrgProfile(await context.tenantDb.organization()) };
      return submitMembershipRequest({
        membership: context.tenantDb.membership,
        storage: context.tenantStorage,
        profile,
        email: context.email,
        waitUntil: context.waitUntil,
        appUrl: context.env.APP_URL,
        orgSlug: input.orgSlug,
        emails: buildRequestEmails(getLocale()),
        newId,
        payload: input.payload,
        idempotencyKey: input.idempotencyKey,
      });
    }),

  /** The club's own list of people, as often as needed: see `docs/import.md`. */
  importPeople: orgOrApiKeyProcedure
    .route({ method: "POST", path: "/orgs/{orgSlug}/intake/people", tags: ["Intake"] })
    .input(z.strictObject({ ...orgInput.shape, ...importPeopleInput.shape }))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => createServices(context).people.importPeople(payload)),

  /** What they owed, were owed or had paid ahead when the club's books here begin: see `docs/import.md`. */
  importBalances: orgOrApiKeyProcedure
    .route({ method: "POST", path: "/orgs/{orgSlug}/intake/balances", tags: ["Intake"] })
    .input(z.strictObject({ ...orgInput.shape, ...importBalancesInput.shape }))
    .handler(({ context, input: { orgSlug: _, ...payload } }) =>
      createServices(context).people.importBalances(payload),
    ),

  getOfferingsApi: orgOrApiKeyProcedure
    .route({ method: "GET", path: "/orgs/{orgSlug}/intake/offerings", tags: ["Intake"] })
    .input(orgInput)
    .handler(async ({ context }) => {
      authorize(context.actor, "bk:prices:read", { organizationId: context.actor.organizationId });
      const profile = { getProfile: async () => parseOrgProfile(await context.tenantDb.organization()) };
      return getOrgJoinOfferings({
        membership: context.tenantDb.membership,
        bookkeeping: context.tenantDb.bookkeeping,
        profile,
        crm: context.tenantDb.crm,
      });
    }),
};

/** Public (no auth) router for the hosted `/join/$orgSlug` page. */
export const publicJoinRouter = {
  getOfferings: publicProcedure
    .route({ method: "GET", path: "/public/orgs/{orgSlug}/offerings", tags: ["Public Join"] })
    .input(orgInput)
    .handler(async ({ context, input }) => {
      const org = await findOrganizationBySlug(context.db, input.orgSlug);
      if (!org) throw new NotFoundError("Organization not found");
      const tenantDb = createTenantDb(context.db, org.id);
      return getOrgJoinOfferings({
        membership: tenantDb.membership,
        bookkeeping: tenantDb.bookkeeping,
        profile: { getProfile: async () => parseOrgProfile(org) },
        crm: tenantDb.crm,
      });
    }),

  submitRequest: publicProcedure
    .route({
      method: "POST",
      path: "/public/orgs/{orgSlug}/membership-requests",
      successStatus: 202,
      tags: ["Public Join"],
    })
    .input(
      orgInput.extend({
        idempotencyKey: z.string().min(8).max(128).optional(),
        payload: joinRequestPayloadSchema,
      }),
    )
    .handler(async ({ context, input }) => {
      const org = await findOrganizationBySlug(context.db, input.orgSlug);
      if (!org) throw new NotFoundError("Organization not found");
      await limitJoinRequests(context, input.payload.email);
      const tenantDb = createTenantDb(context.db, org.id);
      const tenantStorage = createTenantStorage(context.storage, org.id);
      return submitMembershipRequest({
        membership: tenantDb.membership,
        storage: tenantStorage,
        profile: { getProfile: async () => parseOrgProfile(org) },
        email: context.email,
        waitUntil: context.waitUntil,
        appUrl: context.env.APP_URL,
        orgSlug: input.orgSlug,
        emails: buildRequestEmails(getLocale()),
        newId,
        payload: input.payload,
        locale: getLocale(),
        idempotencyKey: input.idempotencyKey,
      });
    }),
};
