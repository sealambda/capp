import { z } from "zod";
import type {
  BookkeepingRepo,
  CoursesPort,
  FleetPort,
  OrgProfilePort,
  PartyDirectoryPort,
} from "../bookkeeping/ports.ts";
import { createBookkeepingService } from "../bookkeeping/service.ts";
import { parseJson, todayInTimeZone } from "../bookkeeping/types.ts";
import type { CrmRepo } from "../crm/ports.ts";
import type { DirectoryAdminPort, StaffAccessPort } from "../directory/ports.ts";
import { shareParty } from "../directory/service.ts";
import { ConflictError, NotFoundError, rethrowPartyError, ValidationError } from "../errors.ts";
import type { EmailPort, StoragePort, WaitUntilFn } from "../ports.ts";
import { type Actor, authorize } from "../rbac.ts";
import { storeWithFiles } from "../storage.ts";
import {
  cardPricesByType,
  computeCardValidity,
  computeCertificateExpiry,
  computeTransferReference,
  defaultSeasonYear,
  isMinorOn,
  requestableCards,
} from "./cards.ts";
import {
  decodeBase64File,
  extensionForMime,
  type JoinRequestPayload,
  joinRequestPayloadSchema,
  type MembershipRepo,
  type StoredApplicant,
} from "./types.ts";

export const approveRequestInput = z.object({
  requestId: z.string().min(1).max(64),
  mergeIntoPartyId: z.string().min(1).max(64).optional(),
  approveMedicalCert: z.boolean().default(false),
});

export const rejectRequestInput = z.object({
  requestId: z.string().min(1).max(64),
  reason: z.string().trim().min(1).max(500),
});

/** How long a reviewer holds a request: a review that died halfway frees it by itself after this. */
const CLAIM_MS = 60_000;

/** `locale` is the language the applicant filled the form in; without it, the caller's own. */
export interface RequestEmails {
  alreadyMemberNotice(input: { orgName: string; portalUrl: string }): { subject: string; text: string; html: string };
  requestReceived(input: { orgName: string; name: string }): { subject: string; text: string; html: string };
  requestApproved(input: {
    orgName: string;
    name: string;
    amountEur: string;
    causale: string;
    iban?: string | undefined;
    accountHolder?: string | undefined;
    portalUrl: string;
    locale?: string | undefined;
  }): { subject: string; text: string; html: string };
  requestRejected(input: { orgName: string; name: string; reason: string; locale?: string | undefined }): {
    subject: string;
    text: string;
    html: string;
  };
}

/** Public offerings (card rules + current prices + bank transfer info) for join forms and API clients. */
export async function getOrgJoinOfferings(deps: {
  membership: Pick<MembershipRepo, "listCardTypes">;
  bookkeeping: Pick<BookkeepingRepo, "listPrices">;
  profile: OrgProfilePort;
  crm: Pick<CrmRepo, "listConsentPurposes">;
  now?: () => number;
}) {
  const orgProfile = await deps.profile.getProfile();
  const on = todayInTimeZone(orgProfile.timeZone, (deps.now ?? Date.now)());
  const [cardTypes, prices, consentPurposes] = await Promise.all([
    deps.membership.listCardTypes(true),
    deps.bookkeeping.listPrices(on),
    deps.crm.listConsentPurposes(true),
  ]);
  const cardPrices = cardPricesByType(prices);
  return {
    orgName: orgProfile.legalName,
    defaultSeasonYear: defaultSeasonYear(cardTypes, on),
    bankTransfer: orgProfile.bankTransfer ?? null,
    legalDocs: orgProfile.legalDocs ?? null,
    cards: requestableCards(cardTypes).map((c) => ({
      code: c.code,
      name: c.name,
      description: c.description,
      isBase: c.isBase,
      requiresMedicalCert: c.requiresMedicalCert,
      periodEndMonth: c.periodEndMonth,
      periodEndDay: c.periodEndDay,
      graceDays: c.graceDays,
      priceCents: cardPrices.get(c.code) ?? null,
    })),
    consentPurposes: consentPurposes.filter((p) => p.showOnJoinForm),
  };
}

/**
 * Submits a new membership request with silent anti-enumeration deduplication.
 * Shared by both the hosted `/join/$orgSlug` page and the private scoped `/api/rest` endpoint.
 */
export async function submitMembershipRequest(deps: {
  membership: MembershipRepo;
  storage: StoragePort;
  profile: OrgProfilePort;
  email: EmailPort;
  waitUntil: WaitUntilFn;
  appUrl: string;
  orgSlug: string;
  emails: RequestEmails;
  newId: (prefix: string) => string;
  payload: JoinRequestPayload;
  /** The applicant's language, when they are the one asking (not a club's website through the API). */
  locale?: string | undefined;
  idempotencyKey?: string | undefined;
  now?: () => number;
}) {
  const { membership, storage, newId, payload } = deps;
  if (deps.idempotencyKey) {
    const existing = await membership.findRequestByIdempotencyKey(deps.idempotencyKey);
    if (existing) return { status: "received" as const, requestId: existing.id };
  }

  const orgProfile = await deps.profile.getProfile();
  const on = todayInTimeZone(orgProfile.timeZone, (deps.now ?? Date.now)());
  const cardTypes = requestableCards(await membership.listCardTypes(true));
  const validCodes = new Set(cardTypes.map((c) => c.code));
  const requestedCards = [...new Set(payload.cards)];
  for (const code of requestedCards) {
    if (!validCodes.has(code)) throw new ValidationError(`Unknown or inactive card "${code}"`);
  }
  const baseCard = cardTypes.find((c) => c.isBase);
  if (baseCard && !requestedCards.includes(baseCard.code)) {
    throw new ValidationError(`Base membership card (${baseCard.name}) is required to join`);
  }

  const seasonYear = payload.seasonYear ?? defaultSeasonYear(cardTypes, on);
  // Refuse a season that is over or too far ahead now, not when an officer approves it.
  for (const card of cardTypes) if (requestedCards.includes(card.code)) computeCardValidity(card, seasonYear, on);
  const requestId = newId("mrq");

  // Everything that can be refused comes before the first file is stored.
  const files: Parameters<typeof storeWithFiles>[1] = [];
  const decode = (base64Data: string, invalid: string) => {
    try {
      return decodeBase64File(base64Data);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : invalid);
    }
  };
  let signedPdfStorageKey: string | null = null;
  if (payload.signedPdf) {
    const bytes = decode(payload.signedPdf.base64Data, "Invalid signed PDF");
    signedPdfStorageKey = `requests/${requestId}/signed.pdf`;
    files.push({ key: signedPdfStorageKey, bytes, contentType: "application/pdf" });
  }
  let medicalCertStorageKey: string | null = null;
  const { medicalCert } = payload;
  if (medicalCert) {
    if (medicalCert.issuedOn > on) throw new ValidationError("Certificate issue date cannot be in the future");
    const bytes = decode(medicalCert.base64Data, "Invalid medical certificate file");
    medicalCertStorageKey = `requests/${requestId}/medical-cert.${extensionForMime(medicalCert.mimeType)}`;
    files.push({ key: medicalCertStorageKey, bytes, contentType: medicalCert.mimeType });
  }

  // Silent server-side matching (never leaked in the HTTP response).
  const emailMatches = await membership.findPartiesByEmail(payload.email);
  const taxMatch = payload.taxCode ? await membership.findPartyByTaxCode(payload.taxCode) : null;
  const emailMember = emailMatches.find((p) => p.tags.includes("member")) ?? null;
  const matchedPartyId = emailMember?.id ?? taxMatch?.id ?? null;
  const matchReason: "email" | "tax_code" | null = emailMember ? "email" : taxMatch ? "tax_code" : null;

  // Store applicant data without raw base64 blobs.
  const { signedPdf: _p, medicalCert: _m, ...cleanPayload } = payload;
  const applicant: StoredApplicant = { ...cleanPayload, ...(deps.locale ? { locale: deps.locale } : {}) };
  try {
    await storeWithFiles(storage, files, {
      insert: () =>
        membership.insertRequest({
          id: requestId,
          kind: "join",
          status: "submitted",
          matchedPartyId,
          matchReason,
          seasonYear,
          requestedCardsJson: JSON.stringify(requestedCards),
          applicantPayloadJson: JSON.stringify(applicant),
          signedPdfStorageKey,
          medicalCertStorageKey,
          medicalCertFileName: medicalCert?.fileName ?? null,
          medicalCertMimeType: medicalCert?.mimeType ?? null,
          medicalCertIssuedOn: medicalCert?.issuedOn ?? null,
          medicalCertKind: medicalCert?.kind ?? null,
          paymentMethodHint: payload.paymentMethodHint,
          idempotencyKey: deps.idempotencyKey ?? null,
        }),
      find: () => membership.getRequestById(requestId),
    });
  } catch (error) {
    // The same form sent twice at once: the other one is the request, and has sent the email.
    const winner = deps.idempotencyKey ? await membership.findRequestByIdempotencyKey(deps.idempotencyKey) : null;
    if (!winner) throw error;
    return { status: "received" as const, requestId: winner.id };
  }

  // Notify the email address directly (neutral HTTP response prevents enumeration).
  const send = (msg: { subject: string; text: string; html: string }) =>
    deps.waitUntil(
      deps.email
        .send({ to: payload.email, ...msg })
        .catch((error) => console.error("Sending join request email failed", String(error))),
    );

  if (emailMember) {
    send(
      deps.emails.alreadyMemberNotice({
        orgName: orgProfile.legalName,
        portalUrl: `${deps.appUrl}/auth/sign-in?redirect=${encodeURIComponent(`/org/${deps.orgSlug}/me`)}`,
      }),
    );
  } else {
    send(
      deps.emails.requestReceived({
        orgName: orgProfile.legalName,
        name: `${payload.firstName} ${payload.lastName}`.trim(),
      }),
    );
  }

  return { status: "received" as const, requestId };
}

export function createMembershipRequestsService(deps: {
  actor: Actor;
  membership: MembershipRepo;
  directory: PartyDirectoryPort & DirectoryAdminPort;
  bookkeeping: BookkeepingRepo;
  fleet: FleetPort;
  courses: CoursesPort;
  storage: StoragePort;
  profile: OrgProfilePort;
  staff: StaffAccessPort;
  crm: CrmRepo;
  email: EmailPort;
  waitUntil: WaitUntilFn;
  appUrl: string;
  orgSlug: string;
  emails: RequestEmails;
  newId: (prefix: string) => string;
  now?: () => number;
}) {
  const { actor, membership, directory, bookkeeping, storage, crm, newId } = deps;
  const now = deps.now ?? Date.now;
  const organization = { organizationId: actor.organizationId };

  /** One charge per request, whoever approves it and however many times. */
  const chargeKey = (requestId: string) => `approve_${requestId}`;

  type RequestRow = NonNullable<Awaited<ReturnType<MembershipRepo["getRequestById"]>>>;
  type Settle = (
    patch: Parameters<MembershipRepo["updateClaimedRequest"]>[2] & { status: "approved" | "rejected" },
  ) => Promise<RequestRow>;

  /**
   * Holds the request while `work` runs, so that two officers (or a double click) cannot both settle
   * it; `work` settles it with the function it is given. If it fails, the request is back in the queue.
   */
  async function review<T>(requestId: string, work: (row: RequestRow, settle: Settle) => Promise<T>): Promise<T> {
    const claimedAt = now();
    const row = await membership.claimRequest(requestId, claimedAt, claimedAt - CLAIM_MS);
    if (!row) {
      const current = await membership.getRequestById(requestId);
      if (!current) throw new NotFoundError("Membership request not found");
      throw new ConflictError(
        current.status === "submitted" ? "Someone is reviewing this request" : `Request is already ${current.status}`,
      );
    }
    try {
      return await work(row, async (patch) => {
        const settled = await membership.updateClaimedRequest(row.id, claimedAt, {
          ...patch,
          reviewedByUserId: actor.userId,
          reviewedAt: now(),
        });
        if (!settled) throw new ConflictError("Someone else took over this request");
        return settled;
      });
    } catch (error) {
      // Does nothing once settled. If even this fails, the claim lapses by itself.
      await membership.updateClaimedRequest(row.id, claimedAt, { reviewedAt: null }).catch(() => null);
      throw error;
    }
  }

  async function approve(row: RequestRow, settle: Settle, input: z.output<typeof approveRequestInput>) {
    const applicant = parseJson<StoredApplicant>(row.applicantPayloadJson);
    const requestedCards = parseJson<string[]>(row.requestedCardsJson);
    const displayName = `${applicant.firstName} ${applicant.lastName}`.trim();
    const timestamp = now();
    const orgProfile = await deps.profile.getProfile();
    const on = todayInTimeZone(orgProfile.timeZone, timestamp);
    const bk = createBookkeepingService({
      actor,
      repo: bookkeeping,
      directory,
      fleet: deps.fleet,
      courses: deps.courses,
      profile: deps.profile,
      cardTypes: membership,
      newId,
      now,
    });
    // A membership with paidNow: false → creates pending_payment cards + open receivable.
    const charge = (member: string) => ({
      recipeId: "membership",
      input: { member, date: on, seasonYear: row.seasonYear, cards: requestedCards, paidNow: false },
    });

    const target = input.mergeIntoPartyId ? await directory.getPartyDetails(input.mergeIntoPartyId) : null;
    if (input.mergeIntoPartyId && !target) throw new NotFoundError("Target party to merge into not found");
    // What an earlier attempt already did.
    const partyKey = `mem_req_${row.id}`;
    const known = target ?? (await directory.getPartyByIdempotencyKey(partyKey));
    const charged = await bookkeeping.findOperation({ idempotencyKey: chargeKey(row.id) });
    if (charged) {
      const { member } = parseJson<{ member?: string }>(charged.inputPayloadJson);
      if (charged.status !== "posted" || !known || member !== known.id) {
        throw new ConflictError("This request was already charged to someone else, or that charge was cancelled");
      }
    } else if (known) {
      // Everything the charge could be refused for, before this person's record is touched.
      await bk.preview(charge(known.id));
    } else {
      for (const card of await membership.listCardTypes(true)) {
        if (requestedCards.includes(card.code)) computeCardValidity(card, row.seasonYear, on);
      }
    }

    let partyId: string;
    if (target) {
      partyId = target.id;
      // The applicant's email and phone are only added as further contacts, below: anyone can fill
      // the form with a member's name and tax code, and must not take over how the club reaches them.
      await directory
        .updateParty(partyId, {
          firstName: target.firstName ?? applicant.firstName,
          lastName: target.lastName ?? applicant.lastName,
          birthDate: target.birthDate ?? applicant.birthDate,
          birthPlace: target.birthPlace ?? applicant.birthPlace,
          birthProvince: target.birthProvince ?? applicant.birthProvince ?? null,
          taxCode: target.taxCode ?? applicant.taxCode ?? null,
          tags: target.tags.includes("member") ? target.tags : [...target.tags, "member"],
        })
        .catch(rethrowPartyError);
    } else if (known) {
      partyId = known.id;
    } else {
      const party = await directory
        .insertParty({
          kind: "person",
          displayName,
          firstName: applicant.firstName,
          lastName: applicant.lastName,
          birthDate: applicant.birthDate,
          birthPlace: applicant.birthPlace,
          birthProvince: applicant.birthProvince ?? null,
          taxCode: applicant.taxCode ?? null,
          vatNumber: null,
          email: applicant.email,
          phone: applicant.phone,
          notes: null,
          tags: ["member"],
          userId: null,
          idempotencyKey: partyKey,
        })
        .catch(rethrowPartyError);
      partyId = party.id;
    }

    const operation = charged ?? (await bk.submit({ ...charge(partyId), idempotencyKey: chargeKey(row.id) })).operation;

    const existingContacts = await crm.listPartyContacts(partyId);
    const mergedContacts = [
      ...existingContacts.map((c) => ({
        id: c.id,
        channel: c.channel,
        value: c.value,
        label: c.label,
        isPreferred: c.isPreferred,
      })),
    ];
    if (!mergedContacts.some((c) => c.channel === "email" && c.value === applicant.email.toLowerCase())) {
      mergedContacts.push({
        id: newId("cnt"),
        channel: "email",
        value: applicant.email.toLowerCase(),
        label: "personal",
        isPreferred: !mergedContacts.some((c) => c.channel === "email" && c.isPreferred),
      });
    }
    if (!mergedContacts.some((c) => c.channel === "phone" && c.value === applicant.phone)) {
      mergedContacts.push({
        id: newId("cnt"),
        channel: "phone",
        value: applicant.phone,
        label: "mobile",
        isPreferred: !mergedContacts.some((c) => c.channel === "phone" && c.isPreferred),
      });
    }
    await crm.replacePartyContacts(partyId, mergedContacts);

    const existingAddresses = await crm.listPartyAddresses(partyId);
    const hasResidence = existingAddresses.some((a) => a.label === "residence" && a.street === applicant.address);
    if (!hasResidence) {
      await crm.replacePartyAddresses(partyId, [
        ...existingAddresses.map((a) => ({
          id: a.id,
          label: a.label,
          street: a.street,
          postalCode: a.postalCode,
          city: a.city,
          province: a.province,
          country: a.country,
          isPrimary: a.isPrimary,
        })),
        {
          id: newId("adr"),
          label: "residence",
          street: applicant.address,
          postalCode: applicant.postalCode,
          city: applicant.city,
          province: applicant.province ?? null,
          country: applicant.country,
          isPrimary: existingAddresses.length === 0,
        },
      ]);
    }

    if (applicant.taxCode) {
      const existingIds = await crm.listPartyIdentifiers(partyId);
      if (!existingIds.some((i) => i.kind === "codice_fiscale")) {
        await crm.replacePartyIdentifiers(partyId, [
          ...existingIds.map((i) => ({
            id: i.id,
            kind: i.kind,
            value: i.value,
            issuer: i.issuer,
            issuedOn: i.issuedOn,
            expiresOn: i.expiresOn,
            isPrimary: i.isPrimary,
          })),
          {
            id: newId("pid"),
            kind: "codice_fiscale",
            value: applicant.taxCode.toUpperCase(),
            issuer: null,
            issuedOn: null,
            expiresOn: null,
            isPrimary: true,
          },
        ]);
      }
    }

    const noticeVersion = applicant.privacyNoticeVersion ?? orgProfile.legalDocs?.privacyNoticeVersion ?? null;
    // The applicant accepted and answered when they sent the form, not when an officer read it.
    const answeredAt = row.createdAt;
    const acceptedAt = (await crm.getMemberRecord(partyId))?.statuteAcceptedAt ?? 0;
    await crm.upsertMemberRecord(partyId, {
      // What the form left empty does not erase what a merged person has on file.
      ...(applicant.guardianName ? { guardianName: applicant.guardianName } : {}),
      ...(applicant.initiative ? { initiative: applicant.initiative } : {}),
      ...(acceptedAt < answeredAt ? { statuteAcceptedAt: answeredAt, privacyNoticeVersion: noticeVersion } : {}),
    });

    const stored = new Map((await crm.listPartyConsents(partyId)).map((consent) => [consent.purposeCode, consent]));
    const answers = Object.entries(applicant.consents ?? {}).flatMap(([purposeCode, granted]) => {
      const current = stored.get(purposeCode);
      // What the person said since stands. So does an earlier refusal: anyone can fill the form with
      // a member's name, and only the member (or an officer they told) turns a no into a yes.
      const stands = current && (current.updatedAt >= answeredAt || (granted && !current.granted));
      return stands ? [] : [{ purposeCode, granted }];
    });
    if (answers.length > 0) {
      await crm.upsertPartyConsents(partyId, answers, { source: "join_form", noticeVersion, updatedAt: answeredAt });
    }

    // If the request brought a medical certificate, promote it into mem_medical_certificates.
    const promoted = (await membership.listMedicalCerts({ partyId })).some(
      (cert) => cert.fileStorageKey === row.medicalCertStorageKey,
    );
    if (row.medicalCertStorageKey && row.medicalCertIssuedOn && !promoted) {
      const certId = newId("med");
      const approved = input.approveMedicalCert;
      await membership.insertMedicalCert({
        id: certId,
        partyId,
        kind: row.medicalCertKind ?? "non_agonistico",
        issuedOn: row.medicalCertIssuedOn,
        expiresOn: computeCertificateExpiry(row.medicalCertIssuedOn),
        fileStorageKey: row.medicalCertStorageKey,
        fileName: row.medicalCertFileName ?? "medical-certificate",
        fileMimeType: row.medicalCertMimeType ?? "application/octet-stream",
        status: approved ? "approved" : "pending_review",
      });
      if (approved) {
        await membership.updateMedicalCert(certId, {
          reviewedByUserId: actor.userId,
          reviewedAt: timestamp,
        });
      }
    }

    await settle({ status: "approved", partyId, operationId: operation.id });

    // Invite a new member to the Member Portal. Never on a merge: accepting the invitation links the
    // login to the person on file, and this address only comes from the form. An officer who knows it
    // is theirs invites them from their profile. A minor's address is their parent's, who acts for
    // them and is not them.
    if (!target && !known?.userId) {
      try {
        if (isMinorOn(applicant.birthDate, on)) {
          await shareParty({ directory, staff: deps.staff }, partyId, applicant.email);
        } else {
          const invitationId = await deps.staff.invite({ email: applicant.email, role: "member" });
          await directory.linkInvitation(partyId, invitationId);
        }
      } catch (error) {
        console.warn("Could not auto-invite approved member", String(error));
      }
    }

    // Send payment instructions email.
    const openItems = await bookkeeping.listOpenItems({ partyIds: [partyId], direction: "receivable" });
    const opTotalCents = openItems
      .filter((i) => i.sourceOperationId === operation.id)
      .reduce((sum, i) => sum + i.originalAmountCents, 0);
    const causale = computeTransferReference({
      seasonYear: row.seasonYear,
      cardCodes: requestedCards,
      cardTypes: await membership.listCardTypes(),
      displayName,
    });
    const msg = deps.emails.requestApproved({
      orgName: orgProfile.legalName,
      name: displayName,
      amountEur: (opTotalCents / 100).toFixed(2),
      causale,
      iban: orgProfile.bankTransfer?.iban,
      accountHolder: orgProfile.bankTransfer?.accountHolder,
      portalUrl: `${deps.appUrl}/auth/sign-in?redirect=${encodeURIComponent(`/org/${deps.orgSlug}/me`)}`,
      locale: applicant.locale,
    });
    deps.waitUntil(
      deps.email
        .send({ to: applicant.email, ...msg })
        .catch((error) => console.error("Sending approval email failed", String(error))),
    );

    return { partyId, operationId: operation.id, totalDueCents: opTotalCents, causale };
  }

  async function reject(row: RequestRow, settle: Settle, reason: string) {
    const charged = await bookkeeping.findOperation({ idempotencyKey: chargeKey(row.id) });
    if (charged?.status === "posted") {
      throw new ConflictError("Approval got as far as the charge: approve again to finish, or cancel the charge first");
    }
    const updated = await settle({
      status: "rejected",
      rejectionReason: reason,
      signedPdfStorageKey: null,
      medicalCertStorageKey: null,
    });
    // Nobody needs a refused applicant's documents (one may be about their health).
    for (const key of [row.signedPdfStorageKey, row.medicalCertStorageKey]) {
      if (!key) continue;
      await storage
        .delete(key)
        .catch((error) => console.error("Deleting a rejected request's file failed", key, String(error)));
    }
    const applicant = parseJson<StoredApplicant>(row.applicantPayloadJson);
    const orgProfile = await deps.profile.getProfile();
    const msg = deps.emails.requestRejected({
      orgName: orgProfile.legalName,
      name: `${applicant.firstName} ${applicant.lastName}`.trim(),
      reason,
      locale: applicant.locale,
    });
    deps.waitUntil(
      deps.email
        .send({ to: applicant.email, ...msg })
        .catch((error) => console.error("Sending rejection email failed", String(error))),
    );
    return updated;
  }

  return {
    async listRequests(status?: "submitted" | "approved" | "rejected" | "cancelled") {
      authorize(actor, "membership:manage", organization);
      const rows = await membership.listRequests(status ? { status } : {});
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        partyId: row.partyId,
        matchedParty: row.matchedParty,
        matchReason: row.matchReason,
        seasonYear: row.seasonYear,
        requestedCards: parseJson<string[]>(row.requestedCardsJson),
        applicant: parseJson<StoredApplicant>(row.applicantPayloadJson),
        hasSignedPdf: row.signedPdfStorageKey !== null,
        hasMedicalCert: row.medicalCertStorageKey !== null,
        medicalCertIssuedOn: row.medicalCertIssuedOn,
        medicalCertKind: row.medicalCertKind,
        paymentMethodHint: row.paymentMethodHint,
        operationId: row.operationId,
        reviewedAt: row.reviewedAt,
        rejectionReason: row.rejectionReason,
        createdAt: row.createdAt,
      }));
    },

    async downloadSignedPdf(requestId: string): Promise<File> {
      authorize(actor, "membership:manage", organization);
      const row = await membership.getRequestById(requestId);
      if (!row?.signedPdfStorageKey) throw new NotFoundError("Signed PDF not found");
      const obj = await storage.get(row.signedPdfStorageKey);
      if (!obj) throw new NotFoundError("Signed PDF not found in storage");
      return new File([await new Response(obj.body).arrayBuffer()], `membership-request-${row.id}.pdf`, {
        type: "application/pdf",
      });
    },

    async downloadRequestMedicalCert(requestId: string): Promise<File> {
      authorize(actor, "medical_cert:review", organization);
      const row = await membership.getRequestById(requestId);
      if (!row?.medicalCertStorageKey) throw new NotFoundError("Medical certificate not found");
      const obj = await storage.get(row.medicalCertStorageKey);
      if (!obj) throw new NotFoundError("Medical certificate not found in storage");
      return new File([await new Response(obj.body).arrayBuffer()], row.medicalCertFileName ?? "medical-certificate", {
        type: row.medicalCertMimeType ?? "application/octet-stream",
      });
    },

    /**
     * Turns a request into a person (new, or merged into one on file) with unpaid cards. Every step
     * finds what an earlier attempt left behind, so approving again after a failure finishes the job.
     */
    async approveRequest(input: z.output<typeof approveRequestInput>) {
      authorize(actor, "membership:manage", organization);
      return review(input.requestId, (row, settle) => approve(row, settle, input));
    },

    async rejectRequest(input: z.output<typeof rejectRequestInput>) {
      authorize(actor, "membership:manage", organization);
      return review(input.requestId, (row, settle) => reject(row, settle, input.reason));
    },
  };
}

export { joinRequestPayloadSchema };
