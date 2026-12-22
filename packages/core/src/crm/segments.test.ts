import { describe, expect, test } from "vitest";
import { buildAudienceCsv, evaluateSegment, preferredContact, type SegmentCandidate } from "./segments.ts";

const baseCandidate = (id: string, overrides: Partial<SegmentCandidate> = {}): SegmentCandidate => ({
  party: {
    id,
    kind: "person",
    displayName: id,
    active: true,
    tags: ["member"],
    crmTags: [],
    email: null,
    phone: null,
    loginEmail: null,
    ...overrides.party,
  },
  contacts: overrides.contacts ?? [],
  consents: overrides.consents ?? [],
  memberships: overrides.memberships ?? [],
  enrollments: overrides.enrollments ?? [],
  memberRecord: overrides.memberRecord ?? null,
});

describe("CRM segment evaluation", () => {
  const candidates: SegmentCandidate[] = [
    baseCandidate("Anna Base", {
      party: {
        id: "p1",
        kind: "person",
        displayName: "Anna Base",
        firstName: "Anna",
        lastName: "Base",
        birthDate: "1995-01-01",
        birthPlace: "Como",
        birthProvince: "CO",
        active: true,
        tags: ["member"],
        crmTags: ["regata"],
        email: "preferred@example.com",
        phone: "+39 333 1",
        loginEmail: "login@example.com",
      },
      contacts: [
        {
          id: "c1",
          partyId: "p1",
          channel: "email",
          value: "login@example.com",
          label: "personal",
          isPreferred: false,
        },
        {
          id: "c2",
          partyId: "p1",
          channel: "email",
          value: "preferred@example.com",
          label: "work",
          isPreferred: true,
        },
        { id: "c3", partyId: "p1", channel: "phone", value: "+39 333 1", label: "mobile", isPreferred: true },
      ],
      consents: [
        {
          id: "cn1",
          partyId: "p1",
          purposeCode: "course_offers",
          granted: true,
          source: "join_form",
          noticeVersion: "2026-12",
          updatedAt: 1,
        },
      ],
      memberships: [
        {
          id: "m1",
          partyId: "p1",
          seasonYear: 2026,
          cardType: "UISP",
          validFrom: "2026-01-01",
          validTo: "2026-12-31",
          graceUntil: "2026-12-31",
          status: "active",
          federationStatus: "issued",
          externalCardNumber: "U1",
          issuedAt: 1,
          sourceOperationId: null,
        },
      ],
      enrollments: [
        {
          partyId: "p1",
          courseId: "crs_base_26",
          courseName: "Corso Base 2026",
          templateId: "tpl_base",
          templateCode: "VELA-BASE",
          startDate: "2026-04-10",
          createdAt: 1,
        },
      ],
      memberRecord: {
        partyId: "p1",
        guardianName: null,
        initiative: "Instagram Reel",
        statuteAcceptedAt: 1,
        privacyNoticeVersion: "2026-12",
      },
    }),
    baseCandidate("Marco Perf", {
      party: {
        id: "p2",
        kind: "person",
        displayName: "Marco Perf",
        active: true,
        tags: ["member"],
        crmTags: [],
        email: "marco@example.com",
        phone: null,
        loginEmail: "marco@example.com",
      },
      consents: [
        {
          id: "cn2",
          partyId: "p2",
          purposeCode: "course_offers",
          granted: true,
          source: "portal",
          noticeVersion: "2026-12",
          updatedAt: 1,
        },
      ],
      enrollments: [
        {
          partyId: "p2",
          courseId: "crs_base_26",
          courseName: "Corso Base 2026",
          templateId: "tpl_base",
          templateCode: "VELA-BASE",
          startDate: "2026-04-10",
          createdAt: 1,
        },
        {
          partyId: "p2",
          courseId: "crs_perf_26",
          courseName: "Corso Perf 2026",
          templateId: "tpl_perf",
          templateCode: "VELA-PERF",
          startDate: "2026-09-10",
          createdAt: 2,
        },
      ],
    }),
    baseCandidate("Luca NoConsent", {
      party: {
        id: "p3",
        kind: "person",
        displayName: "Luca NoConsent",
        active: true,
        tags: ["member"],
        crmTags: [],
        email: "luca@example.com",
        phone: null,
        loginEmail: null,
      },
      consents: [
        {
          id: "cn3",
          partyId: "p3",
          purposeCode: "course_offers",
          granted: false,
          source: "join_form",
          noticeVersion: "2026-12",
          updatedAt: 1,
        },
      ],
      enrollments: [
        {
          partyId: "p3",
          courseId: "crs_base_26",
          courseName: "Corso Base 2026",
          templateId: "tpl_base",
          templateCode: "VELA-BASE",
          startDate: "2026-04-10",
          createdAt: 1,
        },
      ],
    }),
  ];

  test("targets Corso Base 2026 alumni who have not taken Perfezionamento and opted into course_offers", () => {
    const rows = evaluateSegment(
      candidates,
      {
        matchMode: "all",
        rules: [
          { type: "course_template", operator: "attended", templateId: "tpl_base", year: 2026 },
          { type: "course_template", operator: "not_attended", templateId: "tpl_perf" },
          { type: "consent", purposeCode: "course_offers", granted: true },
          { type: "contact", channel: "email", present: true },
        ],
      },
      "2026-06-01",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      displayName: "Anna Base",
      preferredEmail: "preferred@example.com",
      loginEmail: "login@example.com",
      activeCards: ["UISP"],
      crmTags: ["regata"],
    });
  });

  test("supports matchMode any, crm_tag, missing card, and initiative rules", () => {
    const rows = evaluateSegment(
      candidates,
      {
        matchMode: "any",
        rules: [
          { type: "crm_tag", operator: "has", tag: "REGATA" },
          { type: "initiative", contains: "instagram" },
          { type: "membership_card", operator: "missing", cardType: "UISP", seasonYear: 2026 },
        ],
      },
      "2026-06-01",
    );
    expect(rows.map((r) => r.displayName)).toEqual(["Anna Base", "Luca NoConsent", "Marco Perf"]);
  });

  test("preferredContact falls back to first matching contact when none flagged", () => {
    expect(
      preferredContact(
        [
          {
            id: "c1",
            partyId: "p1",
            channel: "email",
            value: "first@example.com",
            label: "personal",
            isPreferred: false,
          },
        ],
        "email",
      ),
    ).toBe("first@example.com");
  });

  test("buildAudienceCsv escapes quotes and commas and uses preferred email", () => {
    const rows = evaluateSegment(
      candidates,
      { matchMode: "all", rules: [{ type: "crm_tag", operator: "has", tag: "regata" }] },
      "2026-06-01",
    );
    const csv = buildAudienceCsv(rows);
    expect(csv).toContain("Preferred Email,Login Email");
    expect(csv).toContain("Anna Base,Anna,Base,preferred@example.com,login@example.com");
  });

  test("buildAudienceCsv keeps a spreadsheet from running what somebody typed as a name", () => {
    const row = {
      id: "pty_1",
      displayName: "x",
      firstName: null,
      lastName: null,
      kind: "person" as const,
      preferredEmail: null,
      loginEmail: null,
      preferredPhone: null,
      tags: [],
      crmTags: [],
      activeCards: [],
      courses: [],
      grantedConsents: [],
    };
    const cell = (value: string) =>
      buildAudienceCsv([{ ...row, displayName: value }])
        .split("\r\n")[1]
        ?.replace(/,{9}$/, "");
    expect(cell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(cell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(cell("-2+cmd|x")).toBe("'-2+cmd|x");
    expect(cell("+39 (0)31 555-123")).toBe("+39 (0)31 555-123");
    expect(cell("Anna-Maria = Rossi")).toBe("Anna-Maria = Rossi");
  });
});
