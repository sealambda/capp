import type { z } from "zod";
import type {
  ConsentPurposeRow,
  ConsentSource,
  consentPurposeInput,
  EnrollmentFact,
  MemberRecordRow,
  memberRecordInput,
  PartyAddressRow,
  PartyConsentRow,
  PartyContactRow,
  PartyIdentifierRow,
  partyAddressInput,
  partyConsentInput,
  partyContactInput,
  partyIdentifierInput,
  SegmentRow,
  segmentInput,
} from "./types.ts";

export interface CrmRepo {
  listConsentPurposes(activeOnly?: boolean): Promise<ConsentPurposeRow[]>;
  /** `null`: the one to change is not there, or the code of a new one is taken. */
  saveConsentPurpose(values: z.output<typeof consentPurposeInput>): Promise<ConsentPurposeRow | null>;

  listPartyContacts(partyId?: string): Promise<PartyContactRow[]>;
  replacePartyContacts(partyId: string, contacts: z.output<typeof partyContactInput>[]): Promise<PartyContactRow[]>;

  listPartyAddresses(partyId?: string): Promise<PartyAddressRow[]>;
  replacePartyAddresses(partyId: string, addresses: z.output<typeof partyAddressInput>[]): Promise<PartyAddressRow[]>;

  listPartyIdentifiers(partyId?: string): Promise<PartyIdentifierRow[]>;
  replacePartyIdentifiers(
    partyId: string,
    identifiers: z.output<typeof partyIdentifierInput>[],
  ): Promise<PartyIdentifierRow[]>;

  listPartyConsents(partyId?: string): Promise<PartyConsentRow[]>;
  upsertPartyConsents(
    partyId: string,
    consents: z.output<typeof partyConsentInput>[],
    meta: { source: ConsentSource; noticeVersion?: string | null; updatedAt: number },
  ): Promise<PartyConsentRow[]>;

  getMemberRecord(partyId: string): Promise<MemberRecordRow | null>;
  listMemberRecords(): Promise<MemberRecordRow[]>;
  upsertMemberRecord(
    partyId: string,
    values: Partial<z.output<typeof memberRecordInput>> & { statuteAcceptedAt?: number | null },
  ): Promise<MemberRecordRow>;

  listSegments(): Promise<SegmentRow[]>;
  getSegment(id: string): Promise<SegmentRow | null>;
  saveSegment(values: z.output<typeof segmentInput> & { createdByUserId: string }): Promise<SegmentRow>;
  deleteSegment(id: string): Promise<boolean>;

  listAllEnrollments(): Promise<EnrollmentFact[]>;
}
