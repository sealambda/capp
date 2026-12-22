import { z } from "zod";
import type {
  BookkeepingRepo,
  CoursesPort,
  FleetPort,
  OrgProfilePort,
  PartyDirectoryPort,
} from "../bookkeeping/ports.ts";
import { ACCOUNT } from "../bookkeeping/primitives.ts";
import { receiptDocument } from "../bookkeeping/receipts.ts";
import { createBookkeepingService } from "../bookkeeping/service.ts";
import { summarizeBalances } from "../bookkeeping/statements.ts";
import { parseJson, todayInTimeZone } from "../bookkeeping/types.ts";
import type { CoursesRepo } from "../courses.ts";
import type { CrmRepo } from "../crm/ports.ts";
import { saveConsents } from "../crm/service.ts";
import type { DirectoryAdminPort } from "../directory/ports.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.ts";
import { type Actor, authorize } from "../rbac.ts";
import {
  type CardTypeRule,
  cardPricesByType,
  classifyMedicalCertStatus,
  computeCardValidity,
  computeTransferReference,
  coversSeason,
  defaultSeasonYear,
  defaultSeasonYearForCard,
  membershipScope,
} from "./cards.ts";
import type { MembershipRepo, portalProfilePatchSchema } from "./types.ts";

export const portalRenewInput = z.object({
  seasonYear: z.number().int().min(2000).max(2100),
  cards: z.array(z.string().trim().min(1).max(64)).min(1).max(10),
  idempotencyKey: z.string().min(8).max(128),
});

export function createPortalService(deps: {
  actor: Actor;
  membership: MembershipRepo;
  directory: PartyDirectoryPort &
    Pick<DirectoryAdminPort, "getPartyDetails" | "updateParty" | "listMemberships" | "listPeople">;
  bookkeeping: BookkeepingRepo;
  fleet: FleetPort;
  courses: CoursesPort & Pick<CoursesRepo, "listEnrollments">;
  profile: OrgProfilePort;
  crm?: CrmRepo;
  newId: (prefix: string) => string;
  now?: () => number;
}) {
  const { actor, membership, directory, bookkeeping, newId } = deps;
  const { now, ownedBy } = membershipScope(actor.organizationId, deps.now);

  /** Internal officer actor for automated member renewals & cancellations (still scoped to this tenant). */
  const systemOfficer = (): Actor => ({
    userId: actor.userId,
    organizationId: actor.organizationId,
    role: "owner",
    scopes: ["*"],
    channel: "ui",
  });

  /** Whoever the caller acts for is, in the policy's terms, the caller's own. */
  const own = ownedBy(actor.userId);

  /** The person asked for, if the caller acts for them; without one, the first they act for. */
  const findPerson = async (partyId?: string) => {
    const people = await directory.listPeople(actor.userId);
    const person = partyId ? people.find(({ id }) => id === partyId) : people[0];
    if (partyId && !person) throw new NotFoundError("Person not found");
    return person ? directory.getPartyDetails(person.id) : null;
  };
  const requirePerson = async (partyId?: string) => {
    const party = await findPerson(partyId);
    if (!party) throw new NotFoundError("No member record is linked to your account");
    return party;
  };

  const makeBookkeeping = () =>
    createBookkeepingService({
      actor: systemOfficer(),
      repo: bookkeeping,
      directory,
      fleet: deps.fleet,
      courses: deps.courses,
      profile: deps.profile,
      cardTypes: membership,
      newId,
      now,
    });

  return {
    async getDashboard(partyId?: string) {
      authorize(actor, "portal:read", own);
      const party = await findPerson(partyId);
      if (!party) return { linked: false as const };
      const orgProfile = await deps.profile.getProfile();
      const on = todayInTimeZone(orgProfile.timeZone, now());
      const [
        cards,
        cardTypes,
        prices,
        medicalCerts,
        accounts,
        sums,
        openItems,
        receipts,
        enrollments,
        contacts,
        addresses,
        identifiers,
        consents,
        consentPurposes,
        memberRecord,
      ] = await Promise.all([
        directory.listMemberships(party.id),
        membership.listCardTypes(true),
        bookkeeping.listPrices(on),
        membership.listMedicalCerts({ partyId: party.id }),
        bookkeeping.listAccounts(),
        bookkeeping.sumPostings({ partyId: party.id }),
        bookkeeping.listOpenItems({ partyIds: [party.id], direction: "receivable", includeSettled: false }),
        membership.listReceiptsForParty(party.id),
        deps.courses.listEnrollments(party.id),
        deps.crm ? deps.crm.listPartyContacts(party.id) : Promise.resolve([]),
        deps.crm ? deps.crm.listPartyAddresses(party.id) : Promise.resolve([]),
        deps.crm ? deps.crm.listPartyIdentifiers(party.id) : Promise.resolve([]),
        deps.crm ? deps.crm.listPartyConsents(party.id) : Promise.resolve([]),
        deps.crm ? deps.crm.listConsentPurposes(true) : Promise.resolve([]),
        deps.crm ? deps.crm.getMemberRecord(party.id) : Promise.resolve(null),
      ]);

      const codes = new Map(accounts.map((a) => [a.id, a.code]));
      const byCode = new Map<string, number>();
      for (const row of sums) byCode.set(codes.get(row.accountId) ?? "", row.sumCents);
      const balances = summarizeBalances(
        accounts,
        byCode,
        Math.max(0, byCode.get(ACCOUNT.receivablesInstitutional) ?? 0),
      );

      const cardPrices = cardPricesByType(prices);

      const currentSeasonYear = defaultSeasonYear(cardTypes, on);
      const heldForCurrentSeason = cards
        .filter((c) => coversSeason(c, currentSeasonYear) && c.status !== "voided")
        .map((c) => c.cardType);

      const safeCerts = medicalCerts.map(({ fileStorageKey: _, ...rest }) => rest);
      const medicalCertSummary = classifyMedicalCertStatus(medicalCerts, on);

      const pendingItems = openItems.map((item) => ({
        id: item.id,
        sourceOperationId: item.sourceOperationId,
        itemDate: item.itemDate,
        dueDate: item.dueDate,
        description: item.description,
        originalAmountCents: item.originalAmountCents,
        allocatedCents: item.allocatedCents,
        openCents: item.originalAmountCents - item.allocatedCents,
        status: item.status,
      }));

      const totalOpenCents = pendingItems.reduce((sum, item) => sum + item.openCents, 0);
      const pendingCardCodes = cards.filter((c) => c.status === "pending_payment").map((c) => c.cardType);
      const transferReference =
        totalOpenCents > 0
          ? computeTransferReference({
              seasonYear: cards.find((c) => c.status === "pending_payment")?.seasonYear ?? currentSeasonYear,
              cardCodes: pendingCardCodes,
              cardTypes,
              displayName: party.displayName,
            })
          : null;

      const primaryAddress = addresses.find((a) => a.isPrimary) ?? addresses[0] ?? null;
      const photoConsent = consents.find((c) => c.purposeCode === "photo_video")?.granted ?? null;
      const personIdentity = {
        partyId: party.id,
        firstName: party.firstName,
        lastName: party.lastName,
        birthDate: party.birthDate,
        birthPlace: party.birthPlace,
        birthProvince: party.birthProvince,
      };
      const projectedProfile = {
        ...personIdentity,
        address: primaryAddress?.street ?? null,
        postalCode: primaryAddress?.postalCode ?? null,
        city: primaryAddress?.city ?? null,
        province: primaryAddress?.province ?? null,
        country: primaryAddress?.country ?? null,
        guardianName: memberRecord?.guardianName ?? null,
        statuteAcceptedAt: memberRecord?.statuteAcceptedAt ?? null,
        privacyNoticeVersion: memberRecord?.privacyNoticeVersion ?? null,
        photoConsent,
      };

      return {
        linked: true as const,
        orgName: orgProfile.legalName,
        loginEmail: party.loginEmail,
        party: {
          id: party.id,
          displayName: party.displayName,
          email: party.email,
          phone: party.phone,
          taxCode: party.taxCode,
          tags: party.tags,
        },
        person: personIdentity,
        contacts,
        addresses,
        identifiers,
        memberRecord,
        consents,
        consentPurposes: consentPurposes.filter((p) => p.showInPortal),
        profile: projectedProfile,
        cards,
        cardCatalog: cardTypes.map((c) => ({
          ...c,
          priceCents: cardPrices.get(c.code) ?? null,
          alreadyHeld: heldForCurrentSeason.includes(c.code),
          suggestedSeasonYear: defaultSeasonYearForCard(c, on),
        })),
        defaultSeasonYear: currentSeasonYear,
        medicalCertSummary,
        medicalCerts: safeCerts,
        balances,
        openItems: pendingItems,
        bankTransfer: orgProfile.bankTransfer ?? null,
        transferReference,
        receipts,
        enrollments,
      };
    },

    async updateProfile(input: z.output<typeof portalProfilePatchSchema>, partyId?: string) {
      authorize(actor, "portal:profile:update", own);
      const party = await requirePerson(partyId);

      const partyPatch: { phone?: string | null; email?: string | null } = {};
      if (input.phone !== undefined) partyPatch.phone = input.phone;
      if (input.email !== undefined) partyPatch.email = input.email;
      if (Object.keys(partyPatch).length > 0 && input.contacts === undefined) {
        await directory.updateParty(party.id, partyPatch);
      }

      if (deps.crm) {
        if (input.contacts !== undefined) {
          await deps.crm.replacePartyContacts(party.id, input.contacts);
        }
        if (input.addresses !== undefined) {
          await deps.crm.replacePartyAddresses(party.id, input.addresses);
        } else if (
          input.address !== undefined ||
          input.postalCode !== undefined ||
          input.city !== undefined ||
          input.province !== undefined ||
          input.country !== undefined
        ) {
          const existing = await deps.crm.listPartyAddresses(party.id);
          const primaryIdx = Math.max(
            0,
            existing.findIndex((a) => a.isPrimary),
          );
          const current = existing[primaryIdx];
          const street = input.address !== undefined ? input.address : (current?.street ?? null);
          const city = input.city !== undefined ? input.city : (current?.city ?? null);
          if (street && city) {
            const nextPrimary = {
              id: current?.id ?? newId("adr"),
              label: current?.label ?? "residence",
              street,
              postalCode: input.postalCode !== undefined ? input.postalCode : (current?.postalCode ?? null),
              city,
              province: input.province !== undefined ? input.province : (current?.province ?? null),
              country: input.country !== undefined ? (input.country ?? "IT") : (current?.country ?? "IT"),
              isPrimary: true,
            };
            const others = existing
              .filter((_, idx) => idx !== primaryIdx)
              .map((a) => ({
                id: a.id,
                label: a.label,
                street: a.street,
                postalCode: a.postalCode,
                city: a.city,
                province: a.province,
                country: a.country,
                isPrimary: false,
              }));
            await deps.crm.replacePartyAddresses(party.id, [nextPrimary, ...others]);
          }
        }
        const consentUpdates: { purposeCode: string; granted: boolean }[] = [...(input.consents ?? [])];
        if (
          input.photoConsent !== undefined &&
          input.photoConsent !== null &&
          !consentUpdates.some((c) => c.purposeCode === "photo_video")
        ) {
          consentUpdates.push({ purposeCode: "photo_video", granted: input.photoConsent });
        }
        await saveConsents(deps.crm, party.id, consentUpdates, { source: "portal", updatedAt: now() });
      }
      return {
        profile: {
          partyId: party.id,
          firstName: party.firstName,
          lastName: party.lastName,
          birthDate: party.birthDate,
          birthPlace: party.birthPlace,
          birthProvince: party.birthProvince,
        },
      };
    },

    async renewMembership(input: z.output<typeof portalRenewInput>, partyId?: string) {
      authorize(actor, "portal:membership:renew", own);
      const party = await requirePerson(partyId);

      const [cardTypes, existingCards, orgProfile, earlier] = await Promise.all([
        membership.listCardTypes(true),
        directory.listMemberships(party.id),
        deps.profile.getProfile(),
        bookkeeping.findOperation({ idempotencyKey: input.idempotencyKey }),
      ]);
      const validCodes = new Set(cardTypes.map((c) => c.code));
      const requested = [...new Set(input.cards)];
      for (const code of requested) {
        if (!validCodes.has(code)) throw new ValidationError(`Unknown or inactive card "${code}"`);
      }

      // A retry repeats the first request to the letter, its date included, and gets the first answer.
      const on = earlier?.occurredOn ?? todayInTimeZone(orgProfile.timeZone, now());
      // Cards already held are refused by the recipe itself, which lets a retry through.
      const holds = (card: CardTypeRule) => {
        const { validTo } = computeCardValidity(card, input.seasonYear, on);
        return existingCards.some(
          (c) => c.cardType === card.code && (c.seasonYear === input.seasonYear || c.validTo === validTo),
        );
      };
      const baseCard = cardTypes.find((c) => c.isBase);
      if (baseCard && !requested.includes(baseCard.code) && !holds(baseCard)) {
        throw new ValidationError(`Base membership card (${baseCard.name}) is required for season ${input.seasonYear}`);
      }

      const bk = makeBookkeeping();
      const result = await bk.submit({
        recipeId: "membership",
        idempotencyKey: input.idempotencyKey,
        input: {
          member: party.id,
          date: on,
          seasonYear: input.seasonYear,
          cards: requested,
          paidNow: false,
        },
      });

      const items = await bookkeeping.listOpenItems({ partyIds: [party.id], direction: "receivable" });
      const createdItems = items.filter((item) => item.sourceOperationId === result.operation.id);
      const totalDueCents = createdItems.reduce((sum, item) => sum + item.originalAmountCents, 0);

      return {
        operation: result.operation,
        totalDueCents,
        bankTransfer: orgProfile.bankTransfer ?? null,
        transferReference: computeTransferReference({
          seasonYear: input.seasonYear,
          cardCodes: requested,
          cardTypes,
          displayName: party.displayName,
        }),
      };
    },

    async cancelUnpaidRenewal(operationId: string, partyId?: string) {
      authorize(actor, "portal:membership:renew", own);
      const party = await requirePerson(partyId);

      const op = await bookkeeping.findOperation({ id: operationId });
      if (!op) throw new NotFoundError("Operation not found");
      if (op.recipeId !== "membership") throw new ForbiddenError("Only membership renewals can be cancelled here");
      const input = parseJson<{ member?: string }>(op.inputPayloadJson);
      if (input.member !== party.id) throw new ForbiddenError("You can only cancel your own renewal");
      if (op.status === "voided") return { status: "voided" as const };

      const items = await bookkeeping.listOpenItems({ partyIds: [party.id], includeSettled: true });
      const opItems = items.filter((item) => item.sourceOperationId === op.id);
      if (opItems.some((item) => item.allocatedCents > 0)) {
        throw new ConflictError("Cannot cancel a renewal that already has payments recorded");
      }

      const bk = makeBookkeeping();
      await bk.voidOperation(op.id, "Cancelled by member before payment");
      return { status: "voided" as const };
    },

    async getReceiptDocument(receiptId: string, partyId?: string) {
      authorize(actor, "portal:read", own);
      const party = await requirePerson(partyId);
      const receipt = await bookkeeping.findReceipt({ id: receiptId });
      if (!receipt || receipt.beneficiaryPartyId !== party.id) throw new NotFoundError("Receipt not found");
      const profile = await deps.profile.getProfile();
      return receiptDocument(profile, receipt, party);
    },
  };
}
