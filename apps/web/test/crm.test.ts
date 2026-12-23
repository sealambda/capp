import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { readXlsx } from "@capp/core/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { acme, key, signIn } from "./ledger.ts";

let alice: AppRouterClient;
let bob: AppRouterClient;
let ivo: AppRouterClient;
let marco: AppRouterClient;

const globex = { orgSlug: "globex" } as const;

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  bob = await signIn("bob@example.com");
  ivo = await signIn("ivo@example.com");
  marco = await signIn("marco@example.com");
});

describe("person vs membership split and CRM", () => {
  test("consent purposes are org-configurable and show up on join offerings and member portal", async () => {
    const custom = await alice.crm.saveConsentPurpose({
      ...acme,
      code: "regatta_alerts",
      name: "Regatta alerts",
      description: "Race calendar and crew calls",
      channel: "email",
      showOnJoinForm: true,
      showInPortal: true,
      sortOrder: 40,
      active: true,
    });
    expect(custom.code).toBe("regatta_alerts");
    // Adding the same code again does not rewrite the one people already answered.
    const { id: _, ...again } = { ...custom, name: "Something else" };
    await expect(alice.crm.saveConsentPurpose({ ...acme, ...again })).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    await expect(alice.crm.saveConsentPurpose({ ...acme, ...again, id: "cpr_gone" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await alice.crm.listConsentPurposes(acme)).find(({ id }) => id === custom.id)).toEqual(custom);

    const offerings = await alice.publicJoin.getOfferings(acme);
    expect(offerings.consentPurposes.map((p) => p.code)).toContain("regatta_alerts");

    // Tenant isolation: globex does not see acme's custom purpose.
    const globexOfferings = await bob.publicJoin.getOfferings(globex);
    expect(globexOfferings.consentPurposes.map((p) => p.code)).not.toContain("regatta_alerts");
  });

  test("join request approval populates split person identity, contacts, addresses, identifiers, consents, and member record", async () => {
    const req = await alice.publicJoin.submitRequest({
      ...acme,
      idempotencyKey: key(),
      payload: {
        firstName: "Elena",
        lastName: "Bianchi",
        birthDate: "1992-03-10",
        birthPlace: "Lecco",
        birthProvince: "LC",
        taxCode: "BNCLNE92C50E507X",
        address: "Via Roma 5",
        postalCode: "23900",
        city: "Lecco",
        province: "LC",
        country: "IT",
        phone: "+39 333 1112223",
        email: "elena.bianchi@example.com",
        guardianName: "Maria Bianchi",
        initiative: "Open Day Primavera",
        statuteAccepted: true,
        consents: { newsletter: true, course_offers: true, regatta_alerts: true, photo_video: false },
        privacyNoticeVersion: "2026-12",
        cards: ["CLUB"],
        paymentMethodHint: "bank_transfer",
      },
    });
    const approved = await alice.memberships.approveRequest({
      ...acme,
      requestId: req.requestId,
      approveMedicalCert: false,
    });

    const profile = await alice.directory.getPartyProfile({ ...acme, id: approved.partyId });
    expect(profile).toMatchObject({
      firstName: "Elena",
      lastName: "Bianchi",
      displayName: "Elena Bianchi",
      birthDate: "1992-03-10",
      birthPlace: "Lecco",
      birthProvince: "LC",
    });
    expect(profile.contacts.find((c) => c.channel === "email" && c.isPreferred)?.value).toBe(
      "elena.bianchi@example.com",
    );
    expect(profile.addresses).toMatchObject([{ label: "residence", street: "Via Roma 5", isPrimary: true }]);
    expect(profile.identifiers).toMatchObject([{ kind: "codice_fiscale", value: "BNCLNE92C50E507X", isPrimary: true }]);
    expect(profile.memberRecord).toMatchObject({
      guardianName: "Maria Bianchi",
      initiative: "Open Day Primavera",
      privacyNoticeVersion: "2026-12",
    });
    expect(profile.memberRecord?.statuteAcceptedAt).toBeTruthy();
    expect(profile.consents.find((c) => c.purposeCode === "course_offers")).toMatchObject({
      granted: true,
      source: "join_form",
    });
    expect(profile.consents.find((c) => c.purposeCode === "photo_video")).toMatchObject({
      granted: false,
      source: "join_form",
    });

    // Updating firstName/lastName via unified updateParty derives displayName automatically.
    await alice.directory.updateParty({
      ...acme,
      id: approved.partyId,
      firstName: "Elena Maria",
      lastName: "Bianchi",
    });
    const renamed = await alice.directory.getPartyProfile({ ...acme, id: approved.partyId });
    expect(renamed.displayName).toBe("Elena Maria Bianchi");
    expect(renamed.firstName).toBe("Elena Maria");
    expect(renamed.lastName).toBe("Bianchi");
  });

  test("saving a profile records only the answers that changed, and keeps how the others were given", async () => {
    const { requestId } = await alice.publicJoin.submitRequest({
      ...acme,
      idempotencyKey: key(),
      payload: {
        firstName: "Carlo",
        lastName: "Consenso",
        birthDate: "1990-03-10",
        birthPlace: "Lecco",
        address: "Via Roma 6",
        postalCode: "23900",
        city: "Lecco",
        country: "IT",
        phone: "+39 333 1112224",
        email: "carlo.consenso@example.com",
        statuteAccepted: true,
        consents: { newsletter: true, course_offers: true, photo_video: false },
        privacyNoticeVersion: "2026-12",
        cards: ["CLUB"],
        paymentMethodHint: "bank_transfer",
      },
    });
    const { partyId: id } = await alice.memberships.approveRequest({ ...acme, requestId, approveMedicalCert: false });
    await alice.directory.grantAccess({ ...acme, id, email: "marco@example.com" });
    const stored = async () => {
      const { consents } = await alice.directory.getPartyProfile({ ...acme, id });
      return Object.fromEntries(
        consents.map((c) => [c.purposeCode, `${c.granted ? "yes" : "no"} ${c.source} ${c.noticeVersion}`]),
      );
    };
    const asJoined = {
      newsletter: "yes join_form 2026-12",
      course_offers: "yes join_form 2026-12",
      photo_video: "no join_form 2026-12",
    };
    expect(await stored()).toEqual(asJoined);

    // Both forms send every box they show, the ones never asked about included (`regatta_alerts`).
    const boxes = (granted: Record<string, boolean>) =>
      ["newsletter", "course_offers", "photo_video", "regatta_alerts"].map((purposeCode) => ({
        purposeCode,
        granted: granted[purposeCode] ?? false,
      }));
    const untouched = boxes({ newsletter: true, course_offers: true });
    await alice.directory.updateParty({ ...acme, id, consents: untouched });
    await marco.portal.updateProfile({ ...acme, partyId: id, consents: untouched });
    expect(await stored()).toEqual(asJoined);

    await marco.portal.updateProfile({ ...acme, partyId: id, consents: boxes({ course_offers: true }) });
    expect(await stored()).toEqual({ ...asJoined, newsletter: "no portal 2026-12" });

    await alice.directory.updateParty({ ...acme, id, consents: boxes({}) });
    expect(await stored()).toEqual({
      ...asJoined,
      newsletter: "no portal 2026-12",
      course_offers: "no staff 2026-12",
    });
  });

  test("member portal decouples preferred contact email from login email, supports multiple addresses and consents", async () => {
    await marco.portal.updateProfile({
      ...acme,
      contacts: [
        { channel: "email", value: "marco@example.com", label: "personal", isPreferred: false },
        { channel: "email", value: "marco.preferita@example.com", label: "work", isPreferred: true },
        { channel: "phone", value: "+39 340 5556667", label: "mobile", isPreferred: true },
      ],
      addresses: [
        {
          label: "residence",
          street: "Via Como 10",
          postalCode: "22100",
          city: "Como",
          province: "CO",
          country: "IT",
          isPrimary: true,
        },
        {
          label: "billing",
          street: "Via Milano 20",
          postalCode: "20100",
          city: "Milano",
          province: "MI",
          country: "IT",
          isPrimary: false,
        },
      ],
      consents: [
        { purposeCode: "newsletter", granted: true },
        { purposeCode: "course_offers", granted: true },
      ],
    });

    const dash = await marco.portal.getDashboard(acme);
    expect(dash.linked).toBe(true);
    if (!dash.linked) return;
    expect(dash.loginEmail).toBe("marco@example.com");
    expect(dash.contacts.find((c) => c.channel === "email" && c.isPreferred)?.value).toBe(
      "marco.preferita@example.com",
    );
    expect(dash.addresses).toHaveLength(2);
    expect(dash.consents.find((c) => c.purposeCode === "course_offers")).toMatchObject({
      granted: true,
      source: "portal",
    });

    // Secondary login email still resolves in directory search.
    const found = await alice.directory.listParties({ ...acme, q: "marco.preferita@example.com" });
    expect(found.map((p) => p.id)).toContain("pty_acme_marco");

    // Duplicate email match checks secondary/contact emails too.
    const profile = await alice.directory.getPartyProfile({ ...acme, id: "pty_acme_marco" });
    expect(profile.loginEmail).toBe("marco@example.com");
    expect(profile.email).toBe("marco.preferita@example.com");
  });

  test("configurable segments target Corso Base alumni without Perfezionamento and export preferred emails", async () => {
    const templates = await alice.courses.listTemplates(acme);
    const baseTpl = templates.find((t) => t.code === "VELA-BASE");
    const perfTpl = templates.find((t) => t.code === "VELA-PERF");
    expect(baseTpl).toBeDefined();
    expect(perfTpl).toBeDefined();

    const baseCourse = await alice.courses.saveCourse({
      ...acme,
      code: "CRM-BASE-2026",
      name: "Corso Base CRM 2026",
      startDate: "2026-04-01",
      templateId: baseTpl?.id,
      active: true,
    });
    const perfCourse = await alice.courses.saveCourse({
      ...acme,
      code: "CRM-PERF-2026",
      name: "Corso Perf CRM 2026",
      startDate: "2026-09-01",
      templateId: perfTpl?.id,
      active: true,
    });

    const p2 = await alice.directory.createParty({
      ...acme,
      kind: "person",
      displayName: "Paolo Perf",
      email: "paolo.perf@example.com",
      tags: ["member"],
      crmTags: ["corso-ok"],
      idempotencyKey: key(),
    });
    await alice.directory.updateParty({
      ...acme,
      id: p2.id,
      consents: [{ purposeCode: "course_offers", granted: true }],
    });

    await alice.courses.addParticipant({ ...acme, id: baseCourse.id, partyId: "pty_acme_marco" });
    await alice.courses.addParticipant({ ...acme, id: baseCourse.id, partyId: p2.id });
    await alice.courses.addParticipant({ ...acme, id: perfCourse.id, partyId: p2.id });

    const rules = [
      { type: "course_template" as const, operator: "attended" as const, templateId: baseTpl?.id ?? "", year: 2026 },
      { type: "course_template" as const, operator: "not_attended" as const, templateId: perfTpl?.id ?? "" },
      { type: "consent" as const, purposeCode: "course_offers", granted: true },
    ];
    const saved = await alice.crm.saveSegment({
      ...acme,
      name: "Base 2026 -> Perf",
      matchMode: "all",
      rules,
    });
    expect(saved.id).toMatch(/^seg_/);

    const preview = await alice.crm.previewSegment({ ...acme, matchMode: "all", rules });
    expect(preview.rows.map((r) => r.id)).toEqual(["pty_acme_marco"]);
    expect(preview.rows[0]?.preferredEmail).toBe("marco.preferita@example.com");
    expect(preview.rows[0]?.loginEmail).toBe("marco@example.com");

    const csv = await (await alice.crm.exportAudienceCsv({ ...acme, matchMode: "all", rules })).body.text();
    expect(csv).toContain("marco.preferita@example.com");
    expect(csv).not.toContain("paolo.perf@example.com");

    const xlsxBytes = new Uint8Array(
      await (await alice.crm.exportAudienceXlsx({ ...acme, matchMode: "all", rules })).body.arrayBuffer(),
    );
    const workbook = readXlsx(xlsxBytes);
    expect(workbook.sheets).toHaveLength(1);
    expect(workbook.sheets[0]?.xml).toContain("marco.preferita@example.com");
    expect(workbook.sheets[0]?.cells.size).toBeGreaterThanOrEqual(2);

    // RBAC: instructor & member cannot read or export CRM segments; globex cannot see acme's segment.
    await expect(ivo.crm.listSegments(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(marco.crm.listSegments(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(bob.crm.getSegment({ ...globex, id: saved.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    await alice.crm.deleteSegment({ ...acme, id: saved.id });
    expect((await alice.crm.listSegments(acme)).some((s) => s.id === saved.id)).toBe(false);
  });
});
