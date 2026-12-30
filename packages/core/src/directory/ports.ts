import type { PartyRef } from "../bookkeeping/ports.ts";
import type { PartyIdentifierRow } from "../crm/types.ts";
import type { MembershipCardView } from "../membership/types.ts";
import type { Role } from "../rbac.ts";

// What the directory service needs on top of the ledger's read port (`PartyDirectoryPort`): its
// own records, and the logins Better Auth keeps.

export interface PartyDetails extends PartyRef {
  code: string | null;
  firstName: string | null;
  lastName: string | null;
  birthDate: string | null;
  birthPlace: string | null;
  birthProvince: string | null;
  email: string | null;
  phone: string | null;
  vatNumber: string | null;
  notes: string | null;
  crmTags: string[];
  /** Email of the linked Better Auth login (read-only; decoupled from contact emails). */
  loginEmail: string | null;
  active: boolean;
  /** The role of the linked login, while it is still a member of the organization. */
  memberRole: string | null;
}

type EditablePartyFields = Pick<
  PartyDetails,
  | "code"
  | "kind"
  | "displayName"
  | "firstName"
  | "lastName"
  | "birthDate"
  | "birthPlace"
  | "birthProvince"
  | "taxCode"
  | "email"
  | "phone"
  | "vatNumber"
  | "notes"
  | "tags"
  | "crmTags"
>;

/** What an import writes about one person. Only additions: what is on file is never replaced. */
export interface PersonImport {
  partyId: string;
  isNew: boolean;
  party: Pick<PartyDetails, "displayName"> &
    Partial<
      Record<"firstName" | "lastName" | "birthDate" | "birthPlace" | "birthProvince", string> & { tags: string[] }
    >;
  /** Their first of each: it becomes the preferred one. */
  email: string | null;
  phone: string | null;
  address: {
    street: string;
    postalCode: string | null;
    city: string;
    province: string | null;
    country: string;
  } | null;
  /** New ones, and ones on file with their empty fields filled. */
  identifiers: Pick<PartyIdentifierRow, "id" | "kind" | "value" | "issuer" | "issuedOn" | "expiresOn" | "isPrimary">[];
  /** New ones, and ones on file that had no number. */
  cards: Pick<
    MembershipCardView,
    | "id"
    | "cardType"
    | "seasonYear"
    | "validFrom"
    | "validTo"
    | "graceUntil"
    | "externalCardNumber"
    | "federationStatus"
  >[];
  certificate: { id: string; kind: "non_agonistico" | "agonistico"; issuedOn: string | null; expiresOn: string } | null;
  guardianName: string | null;
}

export interface DirectoryAdminPort {
  /** The party a request with this key already added, if any. */
  getPartyByIdempotencyKey(key: string): Promise<PartyRef | null>;
  /** Fails when a party with the same idempotency key exists. */
  insertParty(
    values: Pick<EditablePartyFields, "kind" | "displayName" | "notes" | "tags"> & {
      code?: string | null | undefined;
      firstName?: string | null | undefined;
      lastName?: string | null | undefined;
      birthDate?: string | null | undefined;
      birthPlace?: string | null | undefined;
      birthProvince?: string | null | undefined;
      taxCode?: string | null | undefined;
      vatNumber?: string | null | undefined;
      email?: string | null | undefined;
      phone?: string | null | undefined;
      crmTags?: string[] | undefined;
      userId: string | null;
      idempotencyKey: string;
    },
  ): Promise<PartyRef>;
  /** Writes one person of an import, all of it or none. */
  importPerson(person: PersonImport, by: { userId: string; at: number }): Promise<void>;
  updateParty(
    partyId: string,
    values: {
      [K in keyof EditablePartyFields | "active"]?: (EditablePartyFields & { active: boolean })[K] | undefined;
    },
  ): Promise<PartyRef | null>;
  /** Storage keys of the files kept about a person: certificates, and what came with their join requests. */
  listPersonFiles(partyId: string): Promise<string[]>;
  /** Clears a person's private data, all of it or none, and archives them: their name and tax code stay. */
  erasePerson(partyId: string): Promise<void>;
  setPartyUser(partyId: string, userId: string | null): Promise<void>;
  /** The people a login acts for in the personal area: the person it is, then those shared with it. */
  listPeople(userId: string): Promise<{ id: string; displayName: string; self: boolean }[]>;
  /** Every party, archived ones included. */
  listParties(): Promise<PartyDetails[]>;
  getPartyDetails(partyId: string): Promise<PartyDetails | null>;
  /** Active and pending-payment membership cards, newest season first. */
  listMemberships(partyId?: string): Promise<MembershipCardView[]>;
  /** Raw medical certificate snapshots (no health file content or storage keys). */
  listMedicalCertSnapshots(
    partyId?: string,
  ): Promise<{ id: string; partyId: string; status: "pending_review" | "approved" | "rejected"; expiresOn: string }[]>;
  /** Invitations sent for parties to sign in as themselves, still pending and not expired. */
  listPendingInvitations(
    partyId?: string,
  ): Promise<{ partyId: string; invitationId: string; email: string; role: string | null; expiresAt: Date }[]>;
  /** `self`: accepting makes the login this party. `grant`: accepting lets it act for this party. */
  linkInvitation(partyId: string, invitationId: string, kind?: "self" | "grant"): Promise<void>;
  /** Forgets the party's `self` invitations. */
  unlinkInvitations(partyId: string): Promise<void>;
  /** The invitation waiting for that address, whoever it was sent for, and how many parties wait on it. */
  findPendingInvitation(email: string): Promise<{ invitationId: string; role: string | null; parties: number } | null>;
  /** Who acts for the party besides themselves, those still invited included. */
  listPartyGrants(partyId: string): Promise<{ email: string; name: string | null; status: "active" | "invited" }[]>;
  addPartyGrant(partyId: string, memberId: string): Promise<void>;
  /** Removes that address's grant on the party, given or still waiting on an invitation. */
  removePartyGrant(partyId: string, email: string): Promise<void>;
  /** The user id of the organization member who signs in with that email. */
  findMemberUserId(email: string): Promise<string | null>;
  getMember(userId: string): Promise<{ id: string; role: string } | null>;
  countOwners(): Promise<number>;
  getInstructorCompliance(partyId: string, seasonYear: number): Promise<InstructorComplianceRow | null>;
  listInstructorCompliance(seasonYear: number): Promise<InstructorComplianceRow[]>;
  upsertInstructorCompliance(
    values: Omit<InstructorComplianceRow, "id" | "updatedAt">,
  ): Promise<InstructorComplianceRow>;
}

interface InstructorComplianceRow {
  id: string;
  partyId: string;
  seasonYear: number;
  rasdRegistered: boolean;
  rasdRegisteredAt: number | null;
  collaborationAgreementStatus: "missing" | "pending_signature" | "signed";
  collaborationAgreementSignedAt: number | null;
  trainingCardStatus: "not_due" | "to_issue" | "issued";
  trainingCardMembershipId: string | null;
  compensationDeclarationStatus: "missing" | "received";
  notes: string | null;
  updatedAt: number;
}

/** Logins and invitations, as the signed-in caller (Better Auth checks its own permissions too). */
export interface StaffAccessPort {
  /**
   * Sends an invitation and returns its id. An address that already has one waiting is refused,
   * unless `resend` asks for that one to be sent again.
   */
  invite(params: { email: string; role: Role; resend?: boolean }): Promise<string>;
  cancelInvitation(invitationId: string): Promise<void>;
  updateMemberRole(memberId: string, role: Role): Promise<void>;
  removeMember(memberId: string): Promise<void>;
}
