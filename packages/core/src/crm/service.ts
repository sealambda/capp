import type { z } from "zod";
import { buildXlsx } from "../bookkeeping/exports/xlsx.ts";
import type { OrgProfilePort } from "../bookkeeping/ports.ts";
import { todayInTimeZone } from "../bookkeeping/types.ts";
import type { DirectoryAdminPort } from "../directory/ports.ts";
import { ConflictError, NotFoundError } from "../errors.ts";
import { type Actor, authorize } from "../rbac.ts";
import type { CrmRepo } from "./ports.ts";
import { audienceSheet, buildAudienceCsv, evaluateSegment, type SegmentCandidate } from "./segments.ts";
import type { consentPurposeInput, segmentInput, segmentPreviewInput } from "./types.ts";

export function groupByParty<T extends { partyId: string }>(rows: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.partyId) ?? [];
    list.push(row);
    map.set(row.partyId, list);
  }
  return map;
}

/**
 * Records the answers that changed. A profile form sends every box it shows: writing them all would
 * turn a question never asked into a refusal, and lose where, when and under which notice the other
 * answers were given.
 */
export async function saveConsents(
  crm: Pick<CrmRepo, "listPartyConsents" | "upsertPartyConsents">,
  partyId: string,
  answers: Parameters<CrmRepo["upsertPartyConsents"]>[1],
  meta: Parameters<CrmRepo["upsertPartyConsents"]>[2],
) {
  const stored = new Map((await crm.listPartyConsents(partyId)).map((c) => [c.purposeCode, c.granted]));
  const changed = answers.filter((answer) => answer.granted !== (stored.get(answer.purposeCode) ?? false));
  if (changed.length > 0) await crm.upsertPartyConsents(partyId, changed, meta);
}

export function createCrmService(deps: {
  actor: Actor;
  crm: CrmRepo;
  directory: Pick<DirectoryAdminPort, "listParties" | "listMemberships">;
  profile: OrgProfilePort;
  now?: () => number;
}) {
  const { actor, crm, directory } = deps;
  const now = deps.now ?? Date.now;
  const organization = { organizationId: actor.organizationId };

  const loadCandidates = async (): Promise<{ onDate: string; candidates: SegmentCandidate[] }> => {
    const orgProfile = await deps.profile.getProfile();
    const onDate = todayInTimeZone(orgProfile.timeZone, now());
    const [parties, contacts, consents, memberships, enrollments, memberRecords] = await Promise.all([
      directory.listParties(),
      crm.listPartyContacts(),
      crm.listPartyConsents(),
      directory.listMemberships(),
      crm.listAllEnrollments(),
      crm.listMemberRecords(),
    ]);
    const mrMap = new Map(memberRecords.map((row) => [row.partyId, row]));
    const contactsBy = groupByParty(contacts);
    const consentsBy = groupByParty(consents);
    const cardsBy = groupByParty(memberships);
    const enrollsBy = groupByParty(enrollments);
    return {
      onDate,
      candidates: parties.map((party) => ({
        party,
        contacts: contactsBy.get(party.id) ?? [],
        consents: consentsBy.get(party.id) ?? [],
        memberships: cardsBy.get(party.id) ?? [],
        enrollments: enrollsBy.get(party.id) ?? [],
        memberRecord: mrMap.get(party.id) ?? null,
      })),
    };
  };

  return {
    async listConsentPurposes() {
      authorize(actor, "crm:read", organization);
      return crm.listConsentPurposes();
    },

    async saveConsentPurpose(input: z.output<typeof consentPurposeInput>) {
      authorize(actor, "crm:manage", organization);
      const saved = await crm.saveConsentPurpose(input);
      if (saved) return saved;
      if (input.id) throw new NotFoundError("Consent purpose not found");
      throw new ConflictError(`There is already a consent purpose with the code "${input.code}"`);
    },

    async listSegments() {
      authorize(actor, "crm:read", organization);
      return crm.listSegments();
    },

    async getSegment(id: string) {
      authorize(actor, "crm:read", organization);
      const found = await crm.getSegment(id);
      if (!found) throw new NotFoundError("Segment not found");
      return found;
    },

    async saveSegment(input: z.output<typeof segmentInput>) {
      authorize(actor, "crm:manage", organization);
      return crm.saveSegment({ ...input, createdByUserId: actor.userId });
    },

    async deleteSegment(id: string) {
      authorize(actor, "crm:manage", organization);
      if (!(await crm.deleteSegment(id))) throw new NotFoundError("Segment not found");
    },

    async previewSegment(input: z.output<typeof segmentPreviewInput>) {
      authorize(actor, "crm:read", organization);
      const { onDate, candidates } = await loadCandidates();
      const rows = evaluateSegment(candidates, input, onDate);
      return { count: rows.length, rows };
    },

    async exportAudienceCsv(input: z.output<typeof segmentPreviewInput>) {
      authorize(actor, "crm:export", organization);
      const { onDate, candidates } = await loadCandidates();
      return buildAudienceCsv(evaluateSegment(candidates, input, onDate));
    },

    async exportAudienceXlsx(input: z.output<typeof segmentPreviewInput>) {
      authorize(actor, "crm:export", organization);
      const { onDate, candidates } = await loadCandidates();
      return buildXlsx([audienceSheet(evaluateSegment(candidates, input, onDate))]);
    },
  };
}
