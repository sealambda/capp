import type { Sheet } from "../bookkeeping/exports/xlsx.ts";
import type { MembershipCardView } from "../membership/types.ts";
import type {
  AudienceRow,
  ContactChannel,
  EnrollmentFact,
  MemberRecordRow,
  PartyConsentRow,
  PartyContactRow,
  SegmentRule,
} from "./types.ts";

export interface SegmentCandidate {
  party: {
    id: string;
    kind: "person" | "organization";
    displayName: string;
    firstName?: string | null;
    lastName?: string | null;
    birthDate?: string | null;
    birthPlace?: string | null;
    birthProvince?: string | null;
    active: boolean;
    tags: string[];
    crmTags: string[];
    email: string | null;
    phone: string | null;
    loginEmail: string | null;
  };
  contacts: PartyContactRow[];
  consents: PartyConsentRow[];
  memberships: MembershipCardView[];
  enrollments: EnrollmentFact[];
  memberRecord: MemberRecordRow | null;
}

/** Picks the preferred contact for `channel`, falling back to the first contact of that channel. */
export function preferredContact(contacts: readonly PartyContactRow[], channel: ContactChannel): string | null {
  const matching = contacts.filter((c) => c.channel === channel);
  if (matching.length === 0) return null;
  return matching.find((c) => c.isPreferred)?.value ?? matching[0]?.value ?? null;
}

const enrollmentYear = (enrollment: EnrollmentFact): number | null => {
  if (enrollment.startDate) {
    const parsed = Number(enrollment.startDate.slice(0, 4));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return new Date(enrollment.createdAt).getUTCFullYear();
};

function matchesRule(candidate: SegmentCandidate, rule: SegmentRule, onDate: string): boolean {
  switch (rule.type) {
    case "course_template": {
      const attended = candidate.enrollments.some(
        (e) =>
          (e.templateId === rule.templateId || e.templateCode === rule.templateId) &&
          (rule.year === undefined || enrollmentYear(e) === rule.year),
      );
      return rule.operator === "attended" ? attended : !attended;
    }
    case "course_instance": {
      const attended = candidate.enrollments.some((e) => e.courseId === rule.courseId);
      return rule.operator === "attended" ? attended : !attended;
    }
    case "membership_card": {
      const cards = candidate.memberships.filter(
        (m) =>
          m.status !== "voided" &&
          (rule.cardType === undefined || m.cardType === rule.cardType) &&
          (rule.seasonYear === undefined || m.seasonYear === rule.seasonYear),
      );
      const isActiveCard = (m: MembershipCardView) =>
        m.status === "active" && (rule.seasonYear !== undefined || (m.validFrom <= onDate && onDate <= m.graceUntil));
      if (rule.operator === "has_active") return cards.some(isActiveCard);
      if (rule.operator === "has_any") return cards.length > 0;
      return rule.seasonYear !== undefined ? cards.length === 0 : !cards.some(isActiveCard);
    }
    case "consent": {
      const current = candidate.consents.find((c) => c.purposeCode === rule.purposeCode);
      const granted = Boolean(current?.granted);
      return granted === rule.granted;
    }
    case "tag": {
      const has = candidate.party.tags.includes(rule.tag);
      return rule.operator === "has" ? has : !has;
    }
    case "crm_tag": {
      const has = candidate.party.crmTags.some((t) => t.toLowerCase() === rule.tag.toLowerCase());
      return rule.operator === "has" ? has : !has;
    }
    case "contact": {
      const fallback = rule.channel === "email" ? candidate.party.email : candidate.party.phone;
      const value = preferredContact(candidate.contacts, rule.channel) ?? fallback;
      const present = Boolean(value && value.trim().length > 0);
      return present === rule.present;
    }
    case "kind":
      return candidate.party.kind === rule.kind;
    case "initiative": {
      const initiative = candidate.memberRecord?.initiative?.toLowerCase() ?? "";
      return initiative.includes(rule.contains.toLowerCase());
    }
  }
}

export function evaluateSegment(
  candidates: readonly SegmentCandidate[],
  spec: { matchMode: "all" | "any"; rules: readonly SegmentRule[] },
  onDate: string,
): AudienceRow[] {
  const matched = candidates.filter((candidate) => {
    if (!candidate.party.active) return false;
    if (spec.rules.length === 0) return true;
    return spec.matchMode === "all"
      ? spec.rules.every((rule) => matchesRule(candidate, rule, onDate))
      : spec.rules.some((rule) => matchesRule(candidate, rule, onDate));
  });

  return matched
    .map((c): AudienceRow => {
      const activeCards = [
        ...new Set(
          c.memberships
            .filter((m) => m.status === "active" && m.validFrom <= onDate && onDate <= m.graceUntil)
            .map((m) => m.cardType),
        ),
      ];
      return {
        id: c.party.id,
        displayName: c.party.displayName,
        firstName: c.party.firstName ?? null,
        lastName: c.party.lastName ?? null,
        kind: c.party.kind,
        preferredEmail: preferredContact(c.contacts, "email") ?? c.party.email,
        loginEmail: c.party.loginEmail,
        preferredPhone: preferredContact(c.contacts, "phone") ?? c.party.phone,
        tags: c.party.tags,
        crmTags: c.party.crmTags,
        activeCards,
        courses: [...new Set(c.enrollments.map((e) => e.courseName))],
        grantedConsents: c.consents.filter((row) => row.granted).map((row) => row.purposeCode),
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

const csvCell = (value: string | null | undefined): string => {
  const raw = value ?? "";
  // A spreadsheet runs a cell that starts like a formula, and anyone can type one into the public
  // join form: a quote in front makes it text. Phone numbers ("+39 333 …") stay as they are.
  const text = /^[=@\t\r]|^[+-](?![\d\s()./-]*$)/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** RFC 4180 CSV export using each person's preferred contact email (with sign-in email for reference). */
export function buildAudienceCsv(rows: readonly AudienceRow[]): string {
  const header = [
    "Display Name",
    "First Name",
    "Last Name",
    "Preferred Email",
    "Login Email",
    "Preferred Phone",
    "Active Cards",
    "Courses",
    "Granted Consents",
    "CRM Tags",
  ];
  const lines = [
    header.map(csvCell).join(","),
    ...rows.map((row) =>
      [
        row.displayName,
        row.firstName,
        row.lastName,
        row.preferredEmail,
        row.loginEmail,
        row.preferredPhone,
        row.activeCards.join("; "),
        row.courses.join("; "),
        row.grantedConsents.join("; "),
        row.crmTags.join("; "),
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export function audienceSheet(rows: readonly AudienceRow[]): Sheet {
  return {
    name: "Audience",
    columns: [
      { header: "Name", kind: "text", width: 28 },
      { header: "First Name", kind: "text", width: 18 },
      { header: "Last Name", kind: "text", width: 18 },
      { header: "Preferred Email", kind: "text", width: 30 },
      { header: "Login Email", kind: "text", width: 28 },
      { header: "Preferred Phone", kind: "text", width: 18 },
      { header: "Active Cards", kind: "text", width: 22 },
      { header: "Courses", kind: "text", width: 36 },
      { header: "Consents", kind: "text", width: 24 },
      { header: "CRM Tags", kind: "text", width: 20 },
    ],
    rows: rows.map((row) => [
      row.displayName,
      row.firstName,
      row.lastName,
      row.preferredEmail,
      row.loginEmail,
      row.preferredPhone,
      row.activeCards.join(", "),
      row.courses.join(", "),
      row.grantedConsents.join(", "),
      row.crmTags.join(", "),
    ]),
  };
}
