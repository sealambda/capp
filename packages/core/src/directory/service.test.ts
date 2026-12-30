import { describe, expect, test } from "vitest";
import { accounts } from "../bookkeeping/fixtures.ts";
import { parseOrgProfile } from "../bookkeeping/service.ts";
import type { CrmRepo } from "../crm/ports.ts";
import { ConflictError, ForbiddenError, LastOwnerError, NotFoundError, ValidationError } from "../errors.ts";
import type { Actor, Role } from "../rbac.ts";
import type { PartyDetails } from "./ports.ts";
import { createDirectoryService, partyListFilter, partyPatch } from "./service.ts";

const person = (id: string, displayName: string, extra: Partial<PartyDetails> = {}): PartyDetails => ({
  id,
  userId: null,
  kind: "person",
  displayName,
  firstName: null,
  lastName: null,
  birthDate: null,
  birthPlace: null,
  birthProvince: null,
  taxCode: null,
  birthYear: null,
  tags: [],
  code: null,
  email: null,
  phone: null,
  vatNumber: null,
  notes: null,
  crmTags: [],
  loginEmail: null,
  active: true,
  memberRole: null,
  ...extra,
});

/** An organization with two owners' worth of logins, kept in arrays; `staff` records what Better Auth was asked. */
function setup(role: Role, userId = "usr_me") {
  const parties = [
    person("pty_owner", "Olga Owner", { userId: "usr_owner", memberRole: "owner" }),
    person("pty_admin", "Adele Admin", { userId: "usr_admin", memberRole: "admin" }),
    person("pty_ivo", "Ivo Istruttore", { tags: ["instructor"], userId: "usr_ivo", memberRole: "instructor" }),
    person("pty_nina", "Nina Nuova", { tags: ["instructor"] }),
    person("pty_anna", "Anna Socia"),
    person("pty_acme", "ACME S.p.A.", { kind: "organization", tags: ["customer"], vatNumber: "IT123" }),
    person("pty_cantiere", "Cantiere", { kind: "organization", tags: ["supplier"], active: false }),
  ];
  const members = parties.flatMap((party) =>
    party.userId && party.memberRole ? [{ id: `mbr_${party.id}`, userId: party.userId, role: party.memberRole }] : [],
  );
  const invitations: { partyId: string; invitationId: string; email: string; role: string; expiresAt: Date }[] = [];
  const calls: string[] = [];
  const code = (accountCode: string) => accounts.find((account) => account.code === accountCode)?.id ?? "";
  const sums = [
    // Ivo rented a boat (owes 75) and taught two outings (is owed 120).
    { partyId: "pty_ivo", accountId: code("1200"), sumCents: 7500 },
    { partyId: "pty_ivo", accountId: code("2010"), sumCents: -12_000 },
    { partyId: "pty_acme", accountId: code("1210"), sumCents: 122_000 },
    { partyId: "pty_anna", accountId: code("2050"), sumCents: -20_000 },
  ];
  const find = (partyId: string) => parties.find((party) => party.id === partyId) ?? null;
  const directory = {
    getPartyDetails: async (partyId: string) => find(partyId),
    getPartyById: async (partyId: string) => find(partyId),
    getPartyByUserId: async (id: string) => parties.find((party) => party.userId === id) ?? null,
    listParties: async () => parties,
    listMemberships: async (partyId?: string) =>
      [
        // Next season's card, recorded early: newest first, as the repository lists them.
        {
          id: "mem_2",
          partyId: "pty_anna",
          seasonYear: 2100,
          cardType: "UISP",
          validFrom: "2100-01-01",
          validTo: "2100-12-31",
          graceUntil: "2100-12-31",
          status: "active" as const,
          federationStatus: "to_issue" as const,
          externalCardNumber: null,
          issuedAt: null,
          sourceOperationId: null,
        },
        {
          id: "mem_1",
          partyId: "pty_anna",
          seasonYear: 2026,
          cardType: "UISP",
          validFrom: "2026-01-01",
          validTo: "2099-12-31",
          graceUntil: "2099-12-31",
          status: "active" as const,
          federationStatus: "issued" as const,
          externalCardNumber: "UISP-123",
          issuedAt: 1,
          sourceOperationId: null,
        },
      ].filter((card) => !partyId || card.partyId === partyId),
    listPendingInvitations: async (partyId?: string) =>
      invitations.filter((invitation) => !partyId || invitation.partyId === partyId),
    linkInvitation: async (partyId: string, invitationId: string) => {
      invitations.push({ partyId, invitationId, email: "nina@example.com", role: "member", expiresAt: new Date() });
    },
    listPartyGrants: async () => [],
    listMedicalCertSnapshots: async () => [],
    unlinkInvitations: async (partyId: string) => {
      invitations.splice(0, invitations.length, ...invitations.filter((row) => row.partyId !== partyId));
    },
    updateParty: async (partyId: string, values: Partial<PartyDetails>) => {
      const party = find(partyId);
      if (party) Object.assign(party, values);
      return party;
    },
    setPartyUser: async (partyId: string, id: string | null) => {
      const party = find(partyId);
      if (party) Object.assign(party, { userId: id, memberRole: null });
    },
    findMemberUserId: async (email: string) => (email === "ivo@example.com" ? "usr_ivo" : null),
    getMember: async (id: string) => members.find((login) => login.userId === id) ?? null,
    countOwners: async () => members.filter((login) => login.role.split(",").includes("owner")).length,
  };
  const actor: Actor = { userId, organizationId: "org_1", role, scopes: ["*"], channel: "ui" };
  const service = createDirectoryService({
    actor,
    directory: directory as unknown as Parameters<typeof createDirectoryService>[0]["directory"],
    repo: { listAccounts: async () => accounts, sumPostingsByParty: async () => sums },
    courses: { listEnrollments: async () => [], outingsLeft: async () => ({}), outingBalances: async () => ({}) },
    crm: {
      listPartyContacts: async () => [],
      listPartyAddresses: async () => [],
      listPartyIdentifiers: async () => [],
      listPartyConsents: async () => [],
      listConsentPurposes: async () => [],
      getMemberRecord: async () => null,
    } as unknown as CrmRepo,
    profile: { getProfile: async () => parseOrgProfile({ name: "Club", metadata: null }) },
    staff: {
      invite: async ({ email, role: invited }) => {
        calls.push(`invite ${email} ${invited}`);
        return "inv_1";
      },
      cancelInvitation: async (id) => void calls.push(`cancel ${id}`),
      updateMemberRole: async (id, next) => {
        calls.push(`role ${id} ${next}`);
        const login = members.find((row) => row.id === id);
        if (login) login.role = next;
      },
      removeMember: async (id) => void calls.push(`remove ${id}`),
    },
  });
  return { service, parties, members, invitations, calls };
}

const list = (service: ReturnType<typeof setup>["service"], filter: object = {}) =>
  service.listParties(partyListFilter.parse(filter)).then((rows) => rows.map((row) => row.id));

describe("the address book", () => {
  test("tabs, balance chips and search, archived parties hidden unless asked", async () => {
    const { service } = setup("admin");
    expect(await list(service)).toEqual(["pty_owner", "pty_admin", "pty_ivo", "pty_nina", "pty_anna", "pty_acme"]);
    expect(await list(service, { tab: "members" })).toEqual(["pty_anna"]);
    expect(await list(service, { tab: "staff" })).toEqual(["pty_owner", "pty_admin", "pty_ivo", "pty_nina"]);
    expect(await list(service, { tab: "customers" })).toEqual(["pty_acme"]);
    expect(await list(service, { tab: "suppliers" })).toEqual([]);
    expect(await list(service, { tab: "suppliers", includeArchived: true })).toEqual(["pty_cantiere"]);
    expect(await list(service, { balance: "receivable" })).toEqual(["pty_ivo", "pty_acme"]);
    expect(await list(service, { balance: "payable" })).toEqual(["pty_ivo"]);
    expect(await list(service, { balance: "nettable" })).toEqual(["pty_ivo"]);
    expect(await list(service, { balance: "deposit" })).toEqual(["pty_anna"]);
    expect(await list(service, { membership: "active" })).toEqual(["pty_anna"]);
    expect(await list(service, { q: "it123" })).toEqual(["pty_acme"]);
  });

  test("each row carries its balances, card and access", async () => {
    const { service } = setup("owner");
    const rows = await service.listParties(partyListFilter.parse({}));
    expect(rows.find((row) => row.id === "pty_ivo")).toMatchObject({
      access: { status: "active", role: "instructor" },
      balances: {
        receivableDueCents: 7500,
        payableDueCents: 12_000,
        netPositionCents: -4500,
        nettableInstructorCents: 7500,
      },
    });
    expect(rows.find((row) => row.id === "pty_anna")).toMatchObject({
      membership: { seasonYear: 2026, current: true },
      balances: { depositsHeldCents: 20_000, netPositionCents: 0 },
    });
  });

  test("an instructor sees only their own party, and no one else's profile", async () => {
    const { service } = setup("instructor", "usr_ivo");
    expect(await list(service)).toEqual(["pty_ivo"]);
    expect((await service.getPartyProfile("pty_ivo")).displayName).toBe("Ivo Istruttore");
    await expect(service.getPartyProfile("pty_anna")).rejects.toThrow(ForbiddenError);
    await expect(service.updateParty("pty_ivo", partyPatch.parse({ displayName: "Ivo" }))).rejects.toThrow(
      ForbiddenError,
    );
  });

  test("a portal member cannot access the staff directory", async () => {
    const { service } = setup("member", "usr_ivo");
    await expect(list(service)).rejects.toThrow(ForbiddenError);
    await expect(service.getPartyProfile("pty_ivo")).rejects.toThrow(ForbiddenError);
  });

  test("patches clear empty fields and keep the rest", async () => {
    const { service, parties } = setup("admin");
    await service.updateParty("pty_acme", partyPatch.parse({ vatNumber: "", email: "Info@ACME.it" }));
    expect(parties.find((party) => party.id === "pty_acme")).toMatchObject({
      vatNumber: null,
      email: "info@acme.it",
      displayName: "ACME S.p.A.",
    });
  });
});

describe("dashboard access", () => {
  test("an invitation is linked to its party, sent again or cancelled, never doubled", async () => {
    const { service, invitations, calls, parties } = setup("admin");
    await service.inviteStaff("pty_nina", { email: "nina@example.com", role: "member" });
    expect(invitations).toMatchObject([{ partyId: "pty_nina", invitationId: "inv_1" }]);
    expect(parties.find((party) => party.id === "pty_nina")?.email).toBe("nina@example.com");
    expect((await service.getPartyProfile("pty_nina")).access).toMatchObject({ status: "invited", role: "member" });
    await expect(service.inviteStaff("pty_nina", { email: "nina@example.com", role: "member" })).rejects.toThrow(
      ConflictError,
    );
    await service.resendStaffInvite("pty_nina");
    await service.cancelStaffInvite("pty_nina");
    expect(invitations).toEqual([]);
    expect(calls).toEqual(["invite nina@example.com member", "invite nina@example.com member", "cancel inv_1"]);
    await expect(service.cancelStaffInvite("pty_nina")).rejects.toThrow(NotFoundError);
    // Organizations do not sign in; people already signing in are not invited again.
    await expect(service.inviteStaff("pty_acme", { email: "a@acme.it", role: "member" })).rejects.toThrow(
      ValidationError,
    );
    await expect(service.inviteStaff("pty_ivo", { email: "i@example.com", role: "member" })).rejects.toThrow(
      ConflictError,
    );
  });

  test("admins grant and take back instructor, auditor and member access only", async () => {
    const { service, calls } = setup("admin");
    await expect(service.inviteStaff("pty_nina", { email: "n@example.com", role: "owner" })).rejects.toThrow(
      ForbiddenError,
    );
    await expect(service.inviteStaff("pty_nina", { email: "n@example.com", role: "admin" })).rejects.toThrow(
      ForbiddenError,
    );
    await expect(service.updateStaffRole("pty_ivo", "admin")).rejects.toThrow(ForbiddenError);
    await expect(service.updateStaffRole("pty_admin", "member")).rejects.toThrow(ForbiddenError);
    await expect(service.revokeStaffAccess("pty_owner")).rejects.toThrow(ForbiddenError);
    await service.updateStaffRole("pty_ivo", "auditor");
    expect(calls).toEqual(["role mbr_pty_ivo auditor"]);
  });

  test("the last owner can be neither demoted nor removed; a second owner unlocks it", async () => {
    const { service, members } = setup("owner", "usr_owner");
    await expect(service.updateStaffRole("pty_owner", "admin")).rejects.toThrow(LastOwnerError);
    await expect(service.revokeStaffAccess("pty_owner")).rejects.toThrow(LastOwnerError);
    await service.updateStaffRole("pty_admin", "owner");
    expect(members.find((login) => login.userId === "usr_admin")?.role).toBe("owner");
    await service.updateStaffRole("pty_owner", "admin");
  });

  test("revoking removes the login and unlinks it, keeping the party; linking needs a member", async () => {
    const { service, parties, calls } = setup("owner", "usr_owner");
    await service.revokeStaffAccess("pty_ivo");
    expect(calls).toEqual(["remove mbr_pty_ivo"]);
    expect(parties.find((party) => party.id === "pty_ivo")).toMatchObject({
      userId: null,
      displayName: "Ivo Istruttore",
    });
    expect((await service.getPartyProfile("pty_ivo")).access).toEqual({ status: "none" });

    await expect(service.linkExistingUser("pty_nina", "nobody@example.com")).rejects.toThrow(NotFoundError);
    await service.linkExistingUser("pty_nina", "ivo@example.com");
    expect(parties.find((party) => party.id === "pty_nina")?.userId).toBe("usr_ivo");
    await expect(service.linkExistingUser("pty_anna", "ivo@example.com")).rejects.toThrow(ConflictError);
  });
});
