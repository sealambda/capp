import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { createRouterClient } from "@orpc/server";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { acme, key, openItems, rows, scalar, signIn } from "./ledger.ts";

let alice: AppRouterClient;
let bob: AppRouterClient;
let ivo: AppRouterClient;
let marco: AppRouterClient;

const apiKeyClient = (orgSlug: string, token: string): AppRouterClient =>
  createRouterClient(appRouter, {
    context: () => createAppContext(new Headers({ authorization: `Bearer ${token}`, "x-test-org": orgSlug })),
  });

const currentYear = new Date().getUTCFullYear();

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  bob = await signIn("bob@example.com");
  ivo = await signIn("ivo@example.com");
  marco = await signIn("marco@example.com");
});

describe("role isolation and GDPR Art. 9 gating", () => {
  test("portal member cannot access staff directory, bookkeeping, fleet, or courses", async () => {
    await expect(marco.directory.listParties(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(marco.bookkeeping.listOperations(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(marco.fleet.listBoats(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(marco.courses.listCourses(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(marco.memberships.listRequests(acme)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  });

  test("instructor can view own portal, cannot download another member's medical cert, can see eligibility status", async () => {
    const ivoPortal = await ivo.portal.getDashboard(acme);
    expect(ivoPortal.linked).toBe(true);

    const cert = await marco.memberships.recordMedicalCert({
      ...acme,
      partyId: "pty_acme_marco",
      kind: "non_agonistico",
      issuedOn: "2026-05-01",
    });
    // As certificates came before capp kept dates alone.
    const file = `medical-certs/pty_acme_marco/${cert.id}.pdf`;
    await env.BUCKET.put(`org/org_acme/${file}`, "%PDF-1.4");
    await env.DB.prepare("update mem_medical_certificates set file_storage_key = ?, file_name = ? where id = ?")
      .bind(file, "marco-med.pdf", cert.id)
      .run();

    // Instructor and cross-org owner are blocked from downloading the health document.
    await expect(ivo.memberships.downloadMedicalCert({ ...acme, certId: cert.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(bob.memberships.downloadMedicalCert({ orgSlug: "globex", certId: cert.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    // Officer downloads, approves, and verifies computed 1y-1d expiry.
    const downloaded = await alice.memberships.downloadMedicalCert({ ...acme, certId: cert.id });
    expect(downloaded.body.name).toBe("marco-med.pdf");
    const approved = await alice.memberships.reviewMedicalCert({
      ...acme,
      certId: cert.id,
      decision: "approved",
    });
    expect(approved.status).toBe("approved");
    expect(approved.expiresOn).toBe("2027-04-30");

    // Directory exposes only { valid, status, expiresOn } — never the file.
    const list = await alice.directory.listParties(acme);
    const marcoRow = list.find((p) => p.id === "pty_acme_marco");
    expect(marcoRow?.medicalCert).toMatchObject({
      valid: true,
      expiresOn: "2027-04-30",
    });
  });

  test("medical cert rejection stores reason and updates status", async () => {
    const cert = await marco.memberships.recordMedicalCert({
      ...acme,
      partyId: "pty_acme_marco",
      kind: "agonistico",
      issuedOn: "2026-06-01",
    });
    const rejected = await alice.memberships.reviewMedicalCert({
      ...acme,
      certId: cert.id,
      decision: "rejected",
      rejectionReason: "Document unreadable",
    });
    expect(rejected).toMatchObject({ status: "rejected", rejectionReason: "Document unreadable" });
  });

  test("officers write down a certificate by its dates; what a member says of their own waits for them", async () => {
    const { id: partyId } = await alice.directory.createParty({
      ...acme,
      kind: "person",
      displayName: "Certa Datata",
      idempotencyKey: key(),
    });
    const today = new Date().toISOString().slice(0, 10);
    const inYears = (years: number) => `${Number(today.slice(0, 4)) + years}-01-15`;
    const summary = async () => (await alice.directory.getPartyProfile({ ...acme, id: partyId })).medicalCert;
    const record = (client: AppRouterClient, dates: { issuedOn?: string; expiresOn?: string }, orgSlug = "acme") =>
      client.memberships.recordMedicalCert({ orgSlug, partyId, ...dates });

    // Neither date, a day that has yet to come, an end before the start, and a slip of the year.
    for (const dates of [
      {},
      { issuedOn: inYears(1) },
      { issuedOn: "2026-05-01", expiresOn: "2026-04-01" },
      { expiresOn: inYears(5) },
    ]) {
      await expect(record(alice, dates)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(record(ivo, { expiresOn: inYears(1) })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(record(bob, { expiresOn: inYears(1) }, "globex")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await summary()).toMatchObject({ status: "missing" });

    // The club's list often has only the last day.
    const cert = await record(alice, { expiresOn: inYears(1) });
    expect(cert).toMatchObject({ status: "approved", issuedOn: null, expiresOn: inYears(1) });
    expect(await summary()).toMatchObject({ valid: true, expiresOn: inYears(1) });
    expect(await alice.memberships.listMedicalCerts({ ...acme, partyId })).toHaveLength(1);
    await alice.memberships.deleteMedicalCert({ ...acme, certId: cert.id });
    expect(await summary()).toMatchObject({ status: "missing" });

    // Approving keeps the last day that was stated; another issue date moves it.
    const own = await marco.memberships.recordMedicalCert({
      ...acme,
      partyId: "pty_acme_marco",
      issuedOn: "2026-02-01",
      expiresOn: "2026-12-31",
    });
    expect(own.status).toBe("pending_review");
    const review = { ...acme, certId: own.id, decision: "approved" as const };
    expect(await alice.memberships.reviewMedicalCert(review)).toMatchObject({ expiresOn: "2026-12-31" });
    expect(await alice.memberships.reviewMedicalCert({ ...review, issuedOn: "2026-03-01" })).toMatchObject({
      expiresOn: "2027-02-28",
    });
    await alice.memberships.deleteMedicalCert({ ...acme, certId: own.id });
  });
});

describe("private API key intake, anti-enumeration, approval and payment finalization", () => {
  test("end-to-end join -> approve -> pay -> active -> federation ID -> void revert", async () => {
    const { apiKey, token } = await alice.memberships.createApiKey({
      ...acme,
      name: "website-proxy",
      scopes: ["membership:request:create", "bk:prices:read"],
    });
    const external = apiKeyClient("acme", token);

    // Fetch offerings with scoped API key.
    const offerings = await external.memberships.getOfferingsApi(acme);
    expect(offerings.cards.map((c) => c.code)).toEqual(["CLUB", "UISP", "FIV"]);

    // Submit a brand-new applicant.
    const newReq = await external.memberships.submitRequestApi({
      ...acme,
      idempotencyKey: key(),
      payload: {
        firstName: "Giada",
        lastName: "Nuova",
        birthDate: "1995-04-12",
        birthPlace: "Como",
        taxCode: "NVOGDA95D52C933X",
        address: "Via Roma 1",
        postalCode: "22100",
        city: "Como",
        country: "IT",
        phone: "+39 333 0001122",
        email: "giada.nuova@example.com",
        statuteAccepted: true,
        consents: { photo_video: true },
        privacyNoticeVersion: "2026-12",
        seasonYear: 2026,
        cards: ["CLUB", "UISP"],
        paymentMethodHint: "bank_transfer",
        medicalCert: {
          issuedOn: "2026-04-01",
          kind: "non_agonistico",
        },
      },
    });
    expect(newReq.status).toBe("received");

    // Anti-enumeration: submitting an existing member's email returns the exact same shape.
    const dupEmailReq = await external.memberships.submitRequestApi({
      ...acme,
      idempotencyKey: key(),
      payload: {
        firstName: "Marco",
        lastName: "Clone",
        birthDate: "1990-01-01",
        birthPlace: "Como",
        address: "Via Lago 2",
        postalCode: "22100",
        city: "Como",
        country: "IT",
        phone: "+39 333 9998877",
        email: "marco@example.com",
        statuteAccepted: true,
        consents: { photo_video: false },
        privacyNoticeVersion: "2026-12",
        seasonYear: 2026,
        cards: ["CLUB"],
        paymentMethodHint: "bank_transfer",
      },
    });
    expect(Object.keys(dupEmailReq).sort()).toEqual(["requestId", "status"]);
    expect(dupEmailReq.status).toBe("received");

    // Admin inbox sees duplicate-match warning.
    const submitted = await alice.memberships.listRequests({ ...acme, status: "submitted" });
    const marcoMatch = submitted.find((r) => r.id === dupEmailReq.requestId);
    expect(marcoMatch).toMatchObject({ matchReason: "email", matchedParty: { id: "pty_acme_marco" } });

    // Approve Giada → creates pending_payment cards (NOT active yet) + open receivable.
    const approved = await alice.memberships.approveRequest({
      ...acme,
      requestId: newReq.requestId,
      approveMedicalCert: true,
    });
    expect(approved.totalDueCents).toBe(5000);
    expect(await openItems(approved.partyId)).toEqual([
      ["Tessera Club 2026", 2000, 2000],
      ["Tessera UISP 2026", 3000, 3000],
    ]);
    const beforePay = await rows<{ card_type: string; status: string; federation_status: string; valid_to: string }>(
      "select card_type, status, federation_status, valid_to from dir_memberships where party_id = ? order by card_type",
      approved.partyId,
    );
    const todayIso = new Date().toISOString().slice(0, 10);
    const expectedAugEnd = todayIso <= "2026-08-31" ? "2026-08-31" : "2027-08-31";
    expect(beforePay).toEqual([
      {
        card_type: "CLUB",
        status: "pending_payment",
        federation_status: "not_applicable",
        valid_to: expectedAugEnd,
      },
      {
        card_type: "UISP",
        status: "pending_payment",
        federation_status: "to_issue",
        valid_to: expectedAugEnd,
      },
    ]);

    // Duplicate taxCode with a different email flags matchReason: "tax_code".
    const dupCfReq = await external.memberships.submitRequestApi({
      ...acme,
      idempotencyKey: key(),
      payload: {
        firstName: "Giada",
        lastName: "Nuova",
        birthDate: "1995-04-12",
        birthPlace: "Como",
        taxCode: "nvogda95d52c933x",
        address: "Via Roma 1",
        postalCode: "22100",
        city: "Como",
        country: "IT",
        phone: "+39 333 0001122",
        email: "giada.other@example.com",
        statuteAccepted: true,
        consents: { photo_video: true },
        privacyNoticeVersion: "2026-12",
        seasonYear: 2026,
        cards: ["CLUB"],
        paymentMethodHint: "bank_transfer",
      },
    });
    const afterCf = await alice.memberships.listRequests({ ...acme, status: "submitted" });
    expect(afterCf.find((r) => r.id === dupCfReq.requestId)).toMatchObject({
      matchReason: "tax_code",
      matchedParty: { id: approved.partyId },
    });

    // Record payment via member_payment → atomically activates cards + issues receipt.
    const payment = await alice.bookkeeping.submitOperation({
      ...acme,
      recipeId: "member_payment",
      idempotencyKey: key(),
      input: {
        party: approved.partyId,
        date: "2026-05-10",
        amountCents: 5000,
        method: "bank_transfer",
      },
    });
    expect(payment.operation.receiptId).toBeTruthy();

    const afterPay = await rows<{ card_type: string; status: string; federation_status: string }>(
      "select card_type, status, federation_status from dir_memberships where party_id = ? order by card_type",
      approved.partyId,
    );
    expect(afterPay).toEqual([
      { card_type: "CLUB", status: "active", federation_status: "not_applicable" },
      { card_type: "UISP", status: "active", federation_status: "to_issue" },
    ]);

    // Save federation external card number.
    const toIssue = await alice.memberships.listFederationCards({ ...acme, status: "to_issue" });
    const uispCard = toIssue.find((c) => c.partyId === approved.partyId);
    expect(uispCard).toBeDefined();
    const issued = await alice.memberships.markCardIssued({
      ...acme,
      membershipId: uispCard?.id ?? "",
      externalCardNumber: "UISP-2026-999",
    });
    expect(issued).toMatchObject({ federationStatus: "issued", externalCardNumber: "UISP-2026-999" });

    // Voiding the payment atomically reverts cards back to pending_payment.
    await alice.bookkeeping.voidOperation({
      ...acme,
      id: payment.operation.id,
      reason: "Bounced transfer",
    });
    expect(
      await scalar(
        "select count(*) from dir_memberships where party_id = ? and status = 'pending_payment'",
        approved.partyId,
      ),
    ).toBe(2);

    // Revoke key → future calls rejected with 401.
    await alice.memberships.revokeApiKey({ ...acme, keyId: apiKey.id });
    await expect(external.memberships.getOfferingsApi(acme)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
  });

  test("API key scope and tenant boundaries are enforced", async () => {
    const { token } = await alice.memberships.createApiKey({
      ...acme,
      name: "readonly-prices",
      scopes: ["bk:prices:read"],
    });
    const scoped = apiKeyClient("acme", token);
    await expect(scoped.memberships.getOfferingsApi(acme)).resolves.toBeTruthy();
    await expect(
      scoped.memberships.submitRequestApi({
        ...acme,
        payload: {
          firstName: "No",
          lastName: "Scope",
          birthDate: "1990-01-01",
          birthPlace: "Como",
          address: "Via 1",
          postalCode: "22100",
          city: "Como",
          country: "IT",
          phone: "+39 333 0000000",
          email: "noscope@example.com",
          statuteAccepted: true,
          consents: { photo_video: false },
          privacyNoticeVersion: "2026-12",
          cards: ["CLUB"],
          paymentMethodHint: "bank_transfer",
        },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Key belonging to acme cannot access globex.
    await expect(scoped.memberships.getOfferingsApi({ orgSlug: "globex" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: 401,
    });
  });
});

describe("automated self-service renewal and mid-year card add-on", () => {
  test("member renews, cancels unpaid renewal, renews again, pays, downloads receipt, and adds FIV mid-season", async () => {
    // 1. Renew Club + UISP.
    const first = await marco.portal.renewMembership({
      ...acme,
      seasonYear: currentYear,
      cards: ["CLUB", "UISP"],
      idempotencyKey: key(),
    });
    expect(first.totalDueCents).toBe(5000);

    // 2. Cancel unpaid renewal cleanly.
    const cancelled = await marco.portal.cancelUnpaidRenewal({ ...acme, operationId: first.operation.id });
    expect(cancelled.status).toBe("voided");

    // 3. Renew again & admin records payment.
    const second = await marco.portal.renewMembership({
      ...acme,
      seasonYear: currentYear,
      cards: ["CLUB", "UISP"],
      idempotencyKey: key(),
    });
    const pay = await alice.bookkeeping.submitOperation({
      ...acme,
      recipeId: "member_payment",
      idempotencyKey: key(),
      input: {
        party: "pty_acme_marco",
        date: `${currentYear}-05-15`,
        amountCents: 5000,
        method: "bank_transfer",
      },
    });
    expect(pay.operation.receiptId).toBeTruthy();

    // Receipt is accessible in Member Portal.
    const receipt = await marco.portal.getReceipt({ ...acme, receiptId: pay.operation.receiptId ?? "" });
    expect(receipt.totalCents).toBe(5000);

    // 4. Add FIV mid-season without re-paying base CLUB.
    const addon = await marco.portal.renewMembership({
      ...acme,
      seasonYear: currentYear,
      cards: ["FIV"],
      idempotencyKey: key(),
    });
    expect(addon.totalDueCents).toBe(3000);
    const fivRow = await rows<{ valid_to: string; grace_until: string; status: string }>(
      "select valid_to, grace_until, status from dir_memberships where party_id = 'pty_acme_marco' and card_type = 'FIV' and status = 'pending_payment'",
    );
    expect(fivRow[0]).toMatchObject({
      valid_to: `${currentYear}-12-31`,
      grace_until: `${currentYear + 1}-01-31`,
      status: "pending_payment",
    });

    // Cleanly keep unused vars referenced.
    expect(second.operation.id).not.toBe(first.operation.id);
  });

  test("club legal document URLs are editable by officers, exposed on public offerings, and isolated per org", async () => {
    const legalDocs = {
      statuteUrl: "https://acme.example.org/statuto",
      privacyPolicyUrl: "https://acme.example.org/privacy",
      privacyNoticeVersion: "2026-09",
    };
    await expect(marco.memberships.updateClubSettings({ ...acme, legalDocs })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    for (const wrong of [{ statuteUrl: "javascript:alert(1)" }, { privacyNoticeVersion: "x".repeat(33) }]) {
      await expect(
        alice.memberships.updateClubSettings({ ...acme, legalDocs: { ...legalDocs, ...wrong } }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    }
    await alice.memberships.updateClubSettings({ ...acme, legalDocs });

    const offerings = await alice.publicJoin.getOfferings(acme);
    expect(offerings.legalDocs).toEqual(legalDocs);

    const globexOfferings = await bob.publicJoin.getOfferings({ orgSlug: "globex" });
    expect(globexOfferings.legalDocs).toBeNull();
  });

  test("officers set who the club legally is, and receipts keep it as it was when they were issued", async () => {
    const identity = {
      legalName: "Acme Vela ASD",
      legalAddress: "Molo 3, Bari",
      taxCode: "90012340567",
      vatNumber: "03456780131",
    };
    await expect(marco.memberships.updateClubSettings({ ...acme, ...identity })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    const bank = { iban: "IT60X0542811101000000123456", accountHolder: "Acme", bankName: "Banca" };
    await alice.memberships.updateClubSettings({ ...acme, bankTransfer: bank });
    const before = await alice.memberships.getClubSettings(acme);
    expect(before).toMatchObject({ taxCode: "", bankTransfer: bank });

    const pay = async () => {
      const { operation } = await alice.bookkeeping.submitOperation({
        ...acme,
        recipeId: "member_payment",
        input: { party: "pty_acme_marco", date: `${currentYear}-06-01`, amountCents: 1000, method: "bank_transfer" },
        idempotencyKey: key(),
      });
      const receiptId = operation.receiptId ?? "";
      return async () => (await alice.bookkeeping.getReceipt({ ...acme, receiptId })).issuer;
    };
    const early = await pay();
    await alice.memberships.updateClubSettings({ ...acme, ...identity, taxCode: " 90012340567 " });
    expect(await alice.memberships.getClubSettings(acme)).toMatchObject(identity);
    const issued = await pay();
    // Emptying a field clears it; the other settings stay.
    const { legalName, vatNumber } = before;
    const cleared = { legalName, vatNumber, legalAddress: "Molo 9, Bari", taxCode: "91111111111" };
    await alice.memberships.updateClubSettings({ ...acme, ...cleared });
    expect(await alice.memberships.getClubSettings(acme)).toEqual({
      ...before,
      legalAddress: "Molo 9, Bari",
      taxCode: "91111111111",
    });

    expect(await issued()).toEqual(identity);
    // Issued before the club had a tax code: it prints the one there is now.
    expect(await early()).toMatchObject({ legalAddress: "Molo 9, Bari", taxCode: "91111111111" });
    expect((await bob.memberships.getClubSettings({ orgSlug: "globex" })).taxCode).toBe("");
  });

  test("officers can create and delete custom card types, and deletion is blocked once memberships exist", async () => {
    const created = await alice.memberships.createCardType({
      ...acme,
      code: "CSEN",
      name: "CSEN",
      description: "Tessera ente CSEN",
      isBase: false,
      requiresMedicalCert: true,
      federationPartyCode: null,
      periodEndMonth: 8,
      periodEndDay: 31,
      graceDays: 0,
      sortOrder: 40,
      active: true,
    });
    expect(created.code).toBe("CSEN");

    await expect(alice.memberships.deleteCardType({ ...acme, code: "CLUB" })).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });

    await alice.memberships.deleteCardType({ ...acme, code: "CSEN" });
    const types = await alice.memberships.listCardTypes(acme);
    expect(types.some((c) => c.code === "CSEN")).toBe(false);
  });
});
