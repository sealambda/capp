import { portalProfilePatchSchema, portalRenewInput } from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { createServices } from "./services.ts";

const tags = ["Portal"];
const id = z.string().min(1).max(64);
/** Who it is about, among the people the caller acts for; by default the first of them. */
const personInput = orgInput.extend({ partyId: id.optional() });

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

  /** Self-service update of whitelisted contact details and consents. */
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

  /** Returns the printable receipt document for a payment of a person the caller acts for. */
  getReceipt: portal
    .route({ method: "GET", path: "/orgs/{orgSlug}/me/receipts/{receiptId}", tags })
    .input(personInput.extend({ receiptId: id }))
    .handler(({ context, input }) => context.portal.getReceiptDocument(input.receiptId, input.partyId)),
};
