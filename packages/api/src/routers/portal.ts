import {
  ALLOWED_UPLOAD_MIMES,
  MAX_UPLOAD_BYTES,
  MEDICAL_CERT_KINDS,
  NotFoundError,
  portalProfilePatchSchema,
  portalRenewInput,
} from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { download, downloadOutput } from "./download.ts";
import { createMembershipServicesForOrg, createServices } from "./services.ts";

const tags = ["Portal"];
const id = z.string().min(1).max(64);
/** Who it is about, among the people the caller acts for; by default the first of them. */
const personInput = orgInput.extend({ partyId: id.optional() });
const maxBase64Len = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 16;

const portal = orgProcedure.use(({ context, next }) => {
  const services = createServices(context);
  return next({ context: { portal: services.portal } });
});

export const portalRouter = {
  /** The personal area of one person the caller acts for: themselves, or someone shared with them. */
  getDashboard: portal
    .route({ method: "GET", path: "/orgs/{orgSlug}/me", tags })
    .input(personInput)
    .handler(({ context, input }) => context.portal.getDashboard(input.partyId)),

  /** Self-service update of whitelisted contact details and photo consent. */
  updateProfile: portal
    .route({ method: "PATCH", path: "/orgs/{orgSlug}/me/profile", tags })
    .input(personInput.extend(portalProfilePatchSchema.shape))
    .handler(({ context, input: { orgSlug: _, partyId, ...patch } }) => context.portal.updateProfile(patch, partyId)),

  /** Automated self-service membership renewal or mid-year card add-on (creates pending_payment + open item). */
  renewMembership: portal
    .route({ method: "POST", path: "/orgs/{orgSlug}/me/renew", successStatus: 201, tags })
    .input(personInput.extend(portalRenewInput.shape))
    .handler(({ context, input: { orgSlug: _, partyId, ...payload } }) =>
      context.portal.renewMembership(payload, partyId),
    ),

  /** Cancels an unpaid membership renewal (only when zero payments are allocated). */
  cancelUnpaidRenewal: portal
    .route({ method: "POST", path: "/orgs/{orgSlug}/me/renewals/{operationId}/cancel", tags })
    .input(personInput.extend({ operationId: id }))
    .handler(({ context, input }) => context.portal.cancelUnpaidRenewal(input.operationId, input.partyId)),

  /** Uploads a medical certificate for a person the caller acts for. */
  uploadMyMedicalCert: orgProcedure
    .route({ method: "POST", path: "/orgs/{orgSlug}/me/medical-certificates", successStatus: 201, tags })
    .input(
      personInput.extend({
        kind: z.enum(MEDICAL_CERT_KINDS).default("non_agonistico"),
        issuedOn: z.iso.date(),
        file: z.object({
          fileName: z.string().trim().min(1).max(160),
          mimeType: z.enum(ALLOWED_UPLOAD_MIMES),
          base64Data: z.string().min(1).max(maxBase64Len),
        }),
      }),
    )
    .handler(async ({ context, input }) => {
      const people = await context.tenantDb.directory.listPeople(context.actor.userId);
      const person = input.partyId ? people.find((candidate) => candidate.id === input.partyId) : people[0];
      if (!person) throw new NotFoundError("No member record is linked to your account");
      const { membership } = createMembershipServicesForOrg({
        ...context,
        appUrl: context.env.APP_URL,
        orgSlug: input.orgSlug,
      });
      return membership.uploadMedicalCertificate({
        partyId: person.id,
        kind: input.kind,
        issuedOn: input.issuedOn,
        file: input.file,
      });
    }),

  /** Downloads a medical certificate of a person the caller acts for (GDPR Art. 9 gated). */
  downloadMyMedicalCert: orgProcedure
    .route({
      method: "GET",
      path: "/orgs/{orgSlug}/me/medical-certificates/{certId}/file",
      tags,
      outputStructure: "detailed",
    })
    .input(orgInput.extend({ certId: id }))
    .output(downloadOutput)
    .handler(async ({ context, input }) => {
      const { membership } = createMembershipServicesForOrg({
        ...context,
        appUrl: context.env.APP_URL,
        orgSlug: input.orgSlug,
      });
      return download(await membership.downloadMedicalCertificate(input.certId));
    }),

  /** Returns the printable receipt document for a payment of a person the caller acts for. */
  getReceipt: portal
    .route({ method: "GET", path: "/orgs/{orgSlug}/me/receipts/{receiptId}", tags })
    .input(personInput.extend({ receiptId: id }))
    .handler(({ context, input }) => context.portal.getReceiptDocument(input.receiptId, input.partyId)),
};
