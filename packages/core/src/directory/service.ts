import { z } from "zod";
import { IdempotencyConflictError } from "../bookkeeping/errors.ts";
import { partiesSheet } from "../bookkeeping/exports/workbook.ts";
import { buildXlsx } from "../bookkeeping/exports/xlsx.ts";
import type {
  BookkeepingRepo,
  OrgProfilePort,
  PartyCandidate,
  PartyDirectoryPort,
  PartyRef,
} from "../bookkeeping/ports.ts";
import { ACCOUNT } from "../bookkeeping/primitives.ts";
import { summarizeBalances } from "../bookkeeping/statements.ts";
import { todayInTimeZone } from "../bookkeeping/types.ts";
import type { CoursesRepo } from "../courses.ts";
import type { CrmRepo } from "../crm/ports.ts";
import { groupByParty, saveConsents } from "../crm/service.ts";
import {
  memberRecordInput,
  partyAddressInput,
  partyConsentInput,
  partyContactInput,
  partyIdentifierInput,
} from "../crm/types.ts";
import {
  ConflictError,
  ForbiddenError,
  LastOwnerError,
  NotFoundError,
  PartyCodeTakenError,
  rethrowPartyError,
  ValidationError,
} from "../errors.ts";
import { classifyMedicalCertStatus } from "../membership/cards.ts";
import type { MedicalCertSummary } from "../membership/types.ts";
import { type Actor, authorize, can, canGrant, ROLES, type Role } from "../rbac.ts";
import type { DirectoryAdminPort, PartyDetails, StaffAccessPort } from "./ports.ts";

/** What a party is to the school; a party may be several. Membership itself is a season's card. */
export const PARTY_TAGS = ["member", "instructor", "staff", "customer", "supplier", "federation"] as const;

/** A text field a form may leave empty: empty means "none". */
const clearable = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || null);

const optDate = z
  .union([z.literal(""), z.iso.date()])
  .nullable()
  .transform((value) => value || null);

const partyFields = {
  kind: z.enum(["person", "organization"]),
  displayName: z.string().trim().max(120),
  firstName: clearable(80).nullable(),
  lastName: clearable(80).nullable(),
  birthDate: optDate,
  birthPlace: clearable(120).nullable(),
  birthProvince: clearable(40).nullable(),
  taxCode: clearable(32).transform((value) => value?.toUpperCase() ?? null),
  vatNumber: clearable(32),
  email: z.union([z.literal(""), z.email().max(254)]).transform((value) => value.toLowerCase() || null),
  phone: clearable(40),
  notes: clearable(2000),
  /** What card types call a federation by, e.g. `FIV`. */
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$/),
  tags: z.array(z.enum(PARTY_TAGS)).max(PARTY_TAGS.length),
  crmTags: z.array(z.string().trim().min(1).max(40)).max(30),
};

const clearableNullable = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value ? value : null))
    .optional();

function resolveNames(
  kind: "person" | "organization",
  input: {
    displayName?: string | undefined;
    firstName?: string | null | undefined;
    lastName?: string | null | undefined;
  },
  current?: { displayName: string; firstName: string | null; lastName: string | null },
) {
  if (kind === "organization") {
    const displayName = (input.displayName ?? current?.displayName ?? "").trim();
    return { displayName, firstName: null, lastName: null };
  }
  const hasExplicitSplit = input.firstName !== undefined || input.lastName !== undefined;
  if (hasExplicitSplit) {
    const firstName = input.firstName !== undefined ? input.firstName : (current?.firstName ?? null);
    const lastName = input.lastName !== undefined ? input.lastName : (current?.lastName ?? null);
    const combined = [firstName, lastName].filter(Boolean).join(" ").trim();
    const displayName = combined || (input.displayName ?? current?.displayName ?? "").trim();
    return { displayName, firstName, lastName };
  }
  const displayName = (input.displayName ?? current?.displayName ?? "").trim();
  if (current && input.displayName === undefined) {
    return { displayName, firstName: current.firstName, lastName: current.lastName };
  }
  const parts = displayName.split(/\s+/).filter(Boolean);
  const firstName = parts[0] ?? null;
  const lastName = parts.length > 1 ? parts.slice(1).join(" ") : null;
  return { displayName, firstName, lastName };
}

export const partyInput = z
  .object({
    kind: partyFields.kind,
    displayName: partyFields.displayName.optional(),
    firstName: clearableNullable(80),
    lastName: clearableNullable(80),
    birthDate: optDate.optional(),
    birthPlace: clearableNullable(120),
    birthProvince: clearableNullable(40),
    taxCode: partyFields.taxCode.optional(),
    vatNumber: partyFields.vatNumber.optional(),
    email: partyFields.email.optional(),
    phone: partyFields.phone.optional(),
    notes: partyFields.notes.optional(),
    code: partyFields.code.optional(),
    tags: partyFields.tags.default([]),
    crmTags: partyFields.crmTags.optional(),
    /** Links the party to the login of an organization member: how an instructor owns their outings. */
    userEmail: z.email().optional(),
    /** Sent again on a retry, so a request whose answer got lost does not add the same person twice. */
    idempotencyKey: z.string().min(8).max(128),
  })
  .superRefine((value, ctx) => {
    const resolved = resolveNames(value.kind, value);
    if (!resolved.displayName) {
      ctx.addIssue({
        code: "custom",
        path: [value.kind === "person" ? "firstName" : "displayName"],
        message: "Required",
      });
    }
  });

export const partyPatch = z
  .object({
    kind: partyFields.kind,
    displayName: partyFields.displayName,
    firstName: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .transform((v) => (v ? v : null)),
    lastName: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .transform((v) => (v ? v : null)),
    birthDate: optDate,
    birthPlace: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .transform((v) => (v ? v : null)),
    birthProvince: z
      .string()
      .trim()
      .max(40)
      .nullable()
      .transform((v) => (v ? v : null)),
    taxCode: partyFields.taxCode,
    vatNumber: partyFields.vatNumber,
    email: partyFields.email,
    phone: partyFields.phone,
    notes: partyFields.notes,
    code: partyFields.code,
    tags: partyFields.tags,
    crmTags: partyFields.crmTags,
    active: z.boolean(),
    contacts: z.array(partyContactInput).max(20),
    addresses: z.array(partyAddressInput).max(10),
    identifiers: z.array(partyIdentifierInput).max(20),
    consents: z.array(partyConsentInput).max(30),
    memberRecord: memberRecordInput,
  })
  .partial();

export const partyListFilter = z.object({
  tab: z.enum(["members", "staff", "customers", "suppliers", "all"]).default("all"),
  /** `nettable`: owes and is owed at once. */
  balance: z.enum(["receivable", "payable", "nettable", "deposit"]).optional(),
  membership: z.enum(["active", "expired"]).optional(),
  q: z.string().trim().max(120).optional(),
  includeArchived: z.boolean().default(false),
});

export const staffRole = z.enum(ROLES);

/** What pickers and search results show: never the tax code. */
const toView = ({ id, kind, displayName, birthYear, tags }: PartyRef) => ({ id, kind, displayName, birthYear, tags });

const rolesOf = (role: string) => role.split(",").map((part) => part.trim());

type Invitation = Awaited<ReturnType<DirectoryAdminPort["listPendingInvitations"]>>[number];

/**
 * Lets whoever signs in with that address act for the party in the personal area: at once when they
 * already belong to the organization, else when they accept an invitation. An address has one
 * invitation at a time, so a second child waits on the one the parent already got.
 */
export async function shareParty(
  deps: {
    directory: Pick<
      DirectoryAdminPort,
      "findMemberUserId" | "getMember" | "addPartyGrant" | "findPendingInvitation" | "linkInvitation"
    >;
    staff: Pick<StaffAccessPort, "invite">;
  },
  partyId: string,
  email: string,
) {
  const userId = await deps.directory.findMemberUserId(email);
  const login = userId ? await deps.directory.getMember(userId) : null;
  if (login) return deps.directory.addPartyGrant(partyId, login.id);
  const waiting = await deps.directory.findPendingInvitation(email);
  const invitationId = waiting?.invitationId ?? (await deps.staff.invite({ email, role: "member" }));
  await deps.directory.linkInvitation(partyId, invitationId, "grant");
}

/** Whether the party can sign in to the dashboard, is invited to, or neither. */
function accessOf(party: PartyDetails, invitation: Invitation | undefined) {
  if (party.userId && party.memberRole) return { status: "active" as const, role: party.memberRole };
  if (invitation) {
    const { email, role, expiresAt } = invitation;
    return { status: "invited" as const, email, role: role ?? "member", expiresAt: expiresAt.toISOString() };
  }
  return { status: "none" as const };
}

/**
 * People and organizations: the school's address book, each party with its balances, and who
 * among them can sign in. Balances come from the ledger through `BookkeepingRepo`, a party's
 * enrolments from the courses, logins and invitations through `StaffAccessPort` (Better Auth).
 */
export function createDirectoryService(deps: {
  actor: Actor;
  directory: PartyDirectoryPort & DirectoryAdminPort;
  repo: Pick<BookkeepingRepo, "listAccounts" | "sumPostingsByParty">;
  courses: Pick<CoursesRepo, "listEnrollments" | "outingsLeft" | "outingBalances">;
  staff: StaffAccessPort;
  profile: OrgProfilePort;
  crm: CrmRepo;
}) {
  const { actor, directory, crm } = deps;
  const organization = { organizationId: actor.organizationId };
  const ownedBy = (userId: string | null) => ({ ...organization, ...(userId ? { createdById: userId } : {}) });
  const today = async () => todayInTimeZone((await deps.profile.getProfile()).timeZone);

  const requireParty = async (partyId: string) => {
    const party = await directory.getPartyDetails(partyId);
    if (!party) throw new NotFoundError("Party not found");
    return party;
  };
  /** Admins hand out and take back member and auditor access only; owners any. */
  const assertCanGrant = (...roles: string[]) => {
    const forbidden = roles.find((role) => !canGrant(actor.role, role));
    if (forbidden) throw new ForbiddenError(`Role "${actor.role}" cannot manage ${forbidden} access`);
  };
  /** Keeps at least one owner when `role` (a login's current role) loses its owner rights. */
  const assertNotLastOwner = async (role: string) => {
    if (rolesOf(role).includes("owner") && (await directory.countOwners()) <= 1) throw new LastOwnerError();
  };
  const pendingInvitation = async (partyId: string) => (await directory.listPendingInvitations(partyId))[0];
  /** Cancels every invitation waiting for the party (two requests at once can leave two); how many. */
  const cancelInvitations = async (partyId: string) => {
    const invitations = await directory.listPendingInvitations(partyId);
    assertCanGrant(...invitations.map((invitation) => invitation.role ?? "member"));
    for (const invitation of invitations) await deps.staff.cancelInvitation(invitation.invitationId);
    if (invitations.length > 0) await directory.unlinkInvitations(partyId);
    return invitations.length;
  };

  /**
   * The address book with every party's balances, filtered. Members see only their own party.
   * One query per kind of record, whatever the size.
   */
  const listParties = async (filter: z.output<typeof partyListFilter>) => {
    authorize(actor, "directory:read", organization);
    const everyone = can(actor, "bk:party_balances:read", organization);
    const on = await today();
    const [parties, memberships, invitations, accounts, sums, certSnapshots, allContacts] = await Promise.all([
      directory.listParties(),
      directory.listMemberships(),
      directory.listPendingInvitations(),
      deps.repo.listAccounts(),
      deps.repo.sumPostingsByParty(),
      directory.listMedicalCertSnapshots(),
      crm.listPartyContacts(),
    ]);
    const contactsBy = groupByParty(allContacts);
    const certsBy = groupByParty(certSnapshots);
    const cardsBy = groupByParty(memberships);
    const invitationsBy = groupByParty(invitations);
    const codes = new Map(accounts.map((account) => [account.id, account.code]));
    const balances = new Map<string, Map<string, number>>();
    for (const row of sums) {
      const party = balances.get(row.partyId) ?? new Map<string, number>();
      party.set(codes.get(row.accountId) ?? "", row.sumCents);
      balances.set(row.partyId, party);
    }
    const query = filter.q?.toLowerCase();
    // shortcut: filters in memory over every party, fine for a club's few thousand; push them into SQL past that.
    return parties
      .filter((party) => everyone || (party.userId !== null && party.userId === actor.userId))
      .filter((party) => filter.includeArchived || party.active)
      .map((party) => {
        const own = balances.get(party.id) ?? new Map<string, number>();
        // From balances alone, what is open on membership charges is their net balance.
        const summary = summarizeBalances(accounts, own, Math.max(0, own.get(ACCOUNT.receivablesInstitutional) ?? 0));
        // The cards valid today (for a season with composable cards), else pending/newest season's cards.
        const cards = cardsBy.get(party.id) ?? [];
        const activeCards = cards.filter(
          (row) => row.status === "active" && row.validFrom <= on && on <= row.graceUntil,
        );
        const pendingCards = cards.filter((row) => row.status === "pending_payment");
        const pickedSeason = activeCards[0]?.seasonYear ?? pendingCards[0]?.seasonYear ?? cards[0]?.seasonYear;
        const seasonCards = pickedSeason !== undefined ? cards.filter((row) => row.seasonYear === pickedSeason) : [];
        const card = seasonCards[0];
        const cardTypes = [...new Set(seasonCards.map((row) => row.cardType))];
        return {
          id: party.id,
          kind: party.kind,
          displayName: party.displayName,
          tags: party.tags,
          crmTags: party.crmTags,
          email: party.email,
          phone: party.phone,
          vatNumber: party.vatNumber,
          active: party.active,
          emails: (contactsBy.get(party.id) ?? []).flatMap((contact) =>
            contact.channel === "email" ? contact.value : [],
          ),
          membership: card
            ? {
                seasonYear: card.seasonYear,
                cardType: card.cardType,
                cardTypes,
                validTo: card.validTo,
                graceUntil: card.graceUntil,
                status: activeCards.length > 0 ? ("active" as const) : card.status,
                current: activeCards.length > 0,
                pendingPayment: pendingCards.length > 0,
              }
            : null,
          medicalCert: classifyMedicalCertStatus(certsBy.get(party.id) ?? [], on),
          access: accessOf(party, invitationsBy.get(party.id)?.[0]),
          balances: summary,
        };
      })
      .filter((row) => {
        const has = (...tags: string[]) => tags.some((tag) => row.tags.includes(tag));
        const tab = {
          members: has("member") || row.membership !== null,
          staff: has("instructor", "staff") || row.access.status !== "none",
          customers: has("customer"),
          suppliers: has("supplier", "federation"),
          all: true,
        }[filter.tab];
        const { receivableDueCents, payableDueCents, depositsHeldCents } = row.balances;
        const balance =
          !filter.balance ||
          {
            receivable: receivableDueCents > 0,
            payable: payableDueCents > 0,
            nettable: receivableDueCents > 0 && payableDueCents > 0,
            deposit: depositsHeldCents > 0,
          }[filter.balance];
        const membership =
          !filter.membership ||
          (filter.membership === "active" ? row.membership?.current === true : row.membership?.current === false);
        const text =
          !query ||
          [row.displayName, row.email, row.vatNumber, ...row.emails, ...row.crmTags].some((value) =>
            value?.toLowerCase().includes(query),
          );
        return tab && balance && membership && text;
      })
      .map(({ emails: _, ...row }) => row);
  };

  return {
    /**
     * Finds who a name refers to. `exact`: one match, or one whose full name is the query.
     * `ambiguous`: several — ask, never guess. Ranked: full-name match, name starting with the
     * query, active members, most recent activity.
     */
    async resolveParty(params: { query: string; filterTag?: string | undefined }) {
      authorize(actor, "directory:read", organization);
      const query = params.query.trim().toLowerCase();
      const found = await directory.searchParties({
        query,
        activeMemberOn: await today(),
        ...(params.filterTag ? { filterTag: params.filterTag } : {}),
        limit: 20,
      });
      const name = (candidate: PartyCandidate) => candidate.displayName.toLowerCase();
      const rank = (candidate: PartyCandidate) =>
        name(candidate) === query ? 0 : name(candidate).startsWith(query) ? 1 : 2;
      found.sort(
        (a, b) =>
          rank(a) - rank(b) ||
          Number(b.isActiveMember) - Number(a.isActiveMember) ||
          (b.lastActivityDate ?? "").localeCompare(a.lastActivityDate ?? "") ||
          a.displayName.localeCompare(b.displayName),
      );
      const sameName = found.filter((candidate) => name(candidate) === query);
      const matches = found.length > 1 && sameName.length === 1 ? sameName : found;
      return {
        status:
          matches.length === 0
            ? ("not_found" as const)
            : matches.length === 1
              ? ("exact" as const)
              : ("ambiguous" as const),
        candidates: matches.map((candidate) => ({
          ...toView(candidate),
          isActiveMember: candidate.isActiveMember,
          lastActivityDate: candidate.lastActivityDate,
        })),
      };
    },

    /** One party by id: the name behind an id a form or a draft already holds. */
    async getParty(partyId: string) {
      authorize(actor, "directory:read", organization);
      const party = await directory.getPartyById(partyId);
      if (!party) throw new NotFoundError("Party not found");
      return toView(party);
    },

    listParties,

    /** The address book as filtered, with every balance, as a spreadsheet. */
    async exportParties(filter: z.output<typeof partyListFilter>) {
      authorize(actor, "directory:export", organization);
      return buildXlsx([partiesSheet(await listParties(filter))]);
    },

    /** Everything the directory knows about one party: identity, contacts, identifiers, consents, cards, courses, access. */
    async getPartyProfile(partyId: string) {
      const party = await requireParty(partyId);
      authorize(actor, "bk:party_balances:read", ownedBy(party.userId));
      const on = await today();
      const [
        memberships,
        enrollments,
        outingsLeft,
        outingBalances,
        invitation,
        grants,
        certSnapshots,
        contacts,
        addresses,
        identifiers,
        consents,
        consentPurposes,
        memberRecord,
      ] = await Promise.all([
        directory.listMemberships(partyId),
        deps.courses.listEnrollments(partyId),
        deps.courses.outingsLeft([partyId]),
        deps.courses.outingBalances([partyId]),
        pendingInvitation(partyId),
        directory.listPartyGrants(partyId),
        directory.listMedicalCertSnapshots(partyId),
        crm.listPartyContacts(partyId),
        crm.listPartyAddresses(partyId),
        crm.listPartyIdentifiers(partyId),
        crm.listPartyConsents(partyId),
        crm.listConsentPurposes(false),
        crm.getMemberRecord(partyId),
      ]);
      const { memberRole: _, userId, ...details } = party;
      const medicalCert: MedicalCertSummary = classifyMedicalCertStatus(certSnapshots, on);
      return {
        ...details,
        linked: userId !== null,
        contacts,
        addresses,
        identifiers,
        consents,
        consentPurposes,
        memberRecord,
        memberships: memberships.map(({ partyId: _party, ...card }) => card),
        medicalCert,
        enrollments,
        outingsLeft: outingsLeft[partyId] ?? 0,
        outingBalances: outingBalances[partyId] ?? [],
        access: accessOf(party, invitation),
        grants,
      };
    },

    async createParty(input: z.output<typeof partyInput>) {
      authorize(actor, "directory:party:create", organization);
      if (input.tags.length > 0 || input.userEmail || input.code)
        authorize(actor, "directory:party:manage", organization);
      const names = resolveNames(input.kind, input);
      const replayed = await directory.getPartyByIdempotencyKey(input.idempotencyKey);
      // The key of another request: answering with that party would pass it off as this one.
      if (replayed && (replayed.kind !== input.kind || replayed.displayName !== names.displayName)) {
        throw new IdempotencyConflictError();
      }
      if (replayed) return toView(replayed);
      let userId: string | null = null;
      if (input.userEmail) {
        userId = await directory.findMemberUserId(input.userEmail);
        if (!userId) throw new NotFoundError("No member of this organization signs in with that email");
        if (await directory.getPartyByUserId(userId))
          throw new ConflictError("That member is already linked to a person");
      }
      try {
        const party = await directory.insertParty({
          kind: input.kind,
          displayName: names.displayName,
          firstName: names.firstName,
          lastName: names.lastName,
          birthDate: input.birthDate ?? null,
          birthPlace: input.birthPlace ?? null,
          birthProvince: input.birthProvince ?? null,
          taxCode: input.taxCode ?? null,
          vatNumber: input.vatNumber ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          notes: input.notes ?? null,
          code: input.code ?? null,
          tags: input.tags,
          crmTags: input.crmTags ?? [],
          userId,
          idempotencyKey: input.idempotencyKey,
        });
        return toView(party);
      } catch (error) {
        // Two requests with the same key raced: the loser reports the winner's party.
        const winner = await directory.getPartyByIdempotencyKey(input.idempotencyKey);
        if (winner) return toView(winner);
        // Or two requests linked the same login at once: only one party can have it.
        if (userId && (await directory.getPartyByUserId(userId))) {
          throw new ConflictError("That member is already linked to a person");
        }
        rethrowPartyError(error);
      }
    },

    /** Unified update for party identity, roles, tags, notes, contacts, addresses, identifiers, consents, and member record. */
    async updateParty(partyId: string, patch: z.output<typeof partyPatch>) {
      authorize(actor, "directory:party:manage", organization);
      const current = await requireParty(partyId);
      const { contacts, addresses, identifiers, consents, memberRecord, crmTags, ...base } = patch;
      const nextKind = base.kind ?? current.kind;
      const names = resolveNames(nextKind, base, current);
      const cleanCrmTags =
        crmTags !== undefined ? [...new Set(crmTags.map((t) => t.trim()).filter(Boolean))] : undefined;
      // The code is checked before anything is written. Card types and prices keep it as text, so it never changes.
      if (base.code && base.code !== current.code) {
        if (current.code) throw new ValidationError("The code of a party cannot be changed");
        if (await directory.getPartyByCode(base.code)) throw new PartyCodeTakenError();
      }
      // Then identifiers: a tax code someone else has is the other thing that can be refused here.
      if (identifiers !== undefined) {
        await crm.replacePartyIdentifiers(partyId, identifiers).catch(rethrowPartyError);
      }
      const party = await directory
        .updateParty(partyId, {
          ...base,
          displayName: names.displayName,
          firstName: names.firstName,
          lastName: names.lastName,
          ...(cleanCrmTags !== undefined ? { crmTags: cleanCrmTags } : {}),
          ...(contacts !== undefined ? { email: undefined, phone: undefined } : {}),
          ...(identifiers !== undefined ? { taxCode: undefined, vatNumber: undefined } : {}),
        })
        .catch(rethrowPartyError);
      if (!party) throw new NotFoundError("Party not found");
      if (contacts !== undefined) await crm.replacePartyContacts(partyId, contacts);
      if (addresses !== undefined) await crm.replacePartyAddresses(partyId, addresses);
      if (consents !== undefined) {
        await saveConsents(crm, partyId, consents, {
          source: "staff",
          // Not said: the version stored with the answer stays.
          ...(memberRecord?.privacyNoticeVersion && { noticeVersion: memberRecord.privacyNoticeVersion }),
          updatedAt: Date.now(),
        });
      }
      if (memberRecord !== undefined) await crm.upsertMemberRecord(partyId, memberRecord);
      return toView(party);
    },

    // ── Dashboard access ──

    /** Invites the party to sign in; accepting links the new login to the party. */
    async inviteStaff(partyId: string, input: { email: string; role: Role }) {
      authorize(actor, "directory:staff_access:manage", organization);
      assertCanGrant(input.role);
      const party = await requireParty(partyId);
      if (party.kind !== "person") throw new ValidationError("Only a person can sign in");
      if (party.userId && party.memberRole) throw new ConflictError("This person can already sign in");
      if (await pendingInvitation(partyId)) throw new ConflictError("An invitation is already waiting");
      const invitationId = await deps.staff.invite(input);
      await directory.linkInvitation(partyId, invitationId);
      if (!party.email) await directory.updateParty(partyId, { email: input.email.toLowerCase() });
      return { invitationId };
    },

    async resendStaffInvite(partyId: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      const invitation = await pendingInvitation(partyId);
      if (!invitation) throw new NotFoundError("No invitation is waiting");
      const role = staffRole.parse(invitation.role ?? "member");
      assertCanGrant(role);
      return { invitationId: await deps.staff.invite({ email: invitation.email, role, resend: true }) };
    },

    async cancelStaffInvite(partyId: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      if ((await cancelInvitations(partyId)) === 0) throw new NotFoundError("No invitation is waiting");
    },

    /** Links a login that is already a member of the organization (it signed up on its own). */
    async linkExistingUser(partyId: string, email: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      const party = await requireParty(partyId);
      if (party.kind !== "person") throw new ValidationError("Only a person can sign in");
      if (party.userId) throw new ConflictError("This person is already linked to a login");
      // Else the invitation would stay alive, out of sight behind the login linked here.
      if (await pendingInvitation(partyId)) throw new ConflictError("An invitation is waiting: cancel it first");
      const userId = await directory.findMemberUserId(email);
      if (!userId) throw new NotFoundError("No member of this organization signs in with that email");
      if (await directory.getPartyByUserId(userId))
        throw new ConflictError("That member is already linked to a person");
      await directory.setPartyUser(partyId, userId);
    },

    /**
     * Undoes a link made to the wrong person. The login stays in the organization with its role;
     * the person can then be linked or invited again.
     */
    async unlinkUser(partyId: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      const party = await requireParty(partyId);
      if (!party.userId) throw new NotFoundError("This person is not linked to a login");
      const login = await directory.getMember(party.userId);
      if (login) assertCanGrant(...rolesOf(login.role));
      await directory.setPartyUser(partyId, null);
    },

    /** Lets another login act for the person in the personal area: a parent for their child. */
    async grantAccess(partyId: string, email: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      const party = await requireParty(partyId);
      // The personal area is about cards, certificates and courses: a company has none of them yet.
      if (party.kind !== "person") throw new ValidationError("Only a person's area can be shared");
      if (party.loginEmail?.toLowerCase() === email.toLowerCase()) {
        throw new ConflictError("This person already signs in with that email");
      }
      await shareParty({ directory, staff: deps.staff }, partyId, email);
    },

    async revokeGrant(partyId: string, email: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      await requireParty(partyId);
      const grant = (await directory.listPartyGrants(partyId)).find((row) => row.email === email.toLowerCase());
      if (!grant) throw new NotFoundError("Nobody with that email acts for this person");
      await directory.removePartyGrant(partyId, email);
      if (grant.status === "active") return;
      // The invitation goes with its last reason to exist: not while it is for a sibling, or for staff.
      const waiting = await directory.findPendingInvitation(email);
      if (waiting?.parties === 0 && waiting.role === "member") await deps.staff.cancelInvitation(waiting.invitationId);
    },

    async updateStaffRole(partyId: string, role: Role) {
      authorize(actor, "directory:staff_access:manage", organization);
      const party = await requireParty(partyId);
      const login = party.userId ? await directory.getMember(party.userId) : null;
      if (!login) throw new NotFoundError("This person cannot sign in");
      assertCanGrant(...rolesOf(login.role), role);
      if (role !== "owner") await assertNotLastOwner(login.role);
      await deps.staff.updateMemberRole(login.id, role);
    },

    /**
     * Takes dashboard access away: cancels a waiting invitation, removes the login from the
     * organization and unlinks it. The party and everything posted for it stay as they are.
     */
    async revokeStaffAccess(partyId: string) {
      authorize(actor, "directory:staff_access:manage", organization);
      const party = await requireParty(partyId);
      const login = party.userId ? await directory.getMember(party.userId) : null;
      if (login) {
        assertCanGrant(...rolesOf(login.role));
        await assertNotLastOwner(login.role);
      }
      await cancelInvitations(partyId);
      if (login) await deps.staff.removeMember(login.id);
      if (party.userId) await directory.setPartyUser(partyId, null);
    },

    async getInstructorCompliance(partyId: string, seasonYear: number) {
      const party = await requireParty(partyId);
      authorize(actor, "bk:party_balances:read", ownedBy(party.userId));
      return (
        (await directory.getInstructorCompliance(partyId, seasonYear)) ?? {
          id: null,
          partyId,
          seasonYear,
          rasdRegistered: false,
          rasdRegisteredAt: null,
          collaborationAgreementStatus: "missing" as const,
          collaborationAgreementSignedAt: null,
          trainingCardStatus: "to_issue" as const,
          trainingCardMembershipId: null,
          compensationDeclarationStatus: "missing" as const,
          notes: null,
          updatedAt: null,
        }
      );
    },

    async listInstructorCompliance(seasonYear: number) {
      authorize(actor, "directory:party:manage", organization);
      return directory.listInstructorCompliance(seasonYear);
    },

    async updateInstructorCompliance(input: {
      partyId: string;
      seasonYear: number;
      rasdRegistered: boolean;
      collaborationAgreementStatus: "missing" | "pending_signature" | "signed";
      trainingCardStatus: "not_due" | "to_issue" | "issued";
      trainingCardMembershipId: string | null;
      compensationDeclarationStatus: "missing" | "received";
      notes: string | null;
    }) {
      authorize(actor, "directory:party:manage", organization);
      await requireParty(input.partyId);
      const current = await directory.getInstructorCompliance(input.partyId, input.seasonYear);
      const now = Date.now();
      return directory.upsertInstructorCompliance({
        ...input,
        rasdRegisteredAt: input.rasdRegistered ? (current?.rasdRegisteredAt ?? now) : null,
        collaborationAgreementSignedAt:
          input.collaborationAgreementStatus === "signed" ? (current?.collaborationAgreementSignedAt ?? now) : null,
      });
    },
  };
}
