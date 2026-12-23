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

const samplePdfBase64 = btoa("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
const pdfFile = (fileName = "cert.pdf") => ({
  fileName,
  mimeType: "application/pdf" as const,
  base64Data: samplePdfBase64,
});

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

    const cert = await marco.portal.uploadMyMedicalCert({
      ...acme,
      kind: "non_agonistico",
      issuedOn: "2026-05-01",
      file: pdfFile("marco-med.pdf"),
    });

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
    const cert = await marco.portal.uploadMyMedicalCert({
      ...acme,
      kind: "agonistico",
      issuedOn: "2026-06-01",
      file: pdfFile("blurry.pdf"),
    });
    const rejected = await alice.memberships.reviewMedicalCert({
      ...acme,
      certId: cert.id,
      decision: "rejected",
      rejectionReason: "Document unreadable",
    });
    expect(rejected).toMatchObject({ status: "rejected", rejectionReason: "Document unreadable" });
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
          ...pdfFile("giada-cert.pdf"),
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
    await expect(
      marco.memberships.updateLegalDocsSettings({
        ...acme,
        statuteUrl: "https://example.org/statuto",
        privacyPolicyUrl: "https://example.org/privacy",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    await expect(
      alice.memberships.updateLegalDocsSettings({
        ...acme,
        statuteUrl: "javascript:alert(1)",
        privacyPolicyUrl: "",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });

    const saved = await alice.memberships.updateLegalDocsSettings({
      ...acme,
      statuteUrl: "https://acme.example.org/statuto",
      privacyPolicyUrl: "https://acme.example.org/privacy",
      privacyNoticeVersion: "2026-09",
    });
    expect(saved).toEqual({
      statuteUrl: "https://acme.example.org/statuto",
      privacyPolicyUrl: "https://acme.example.org/privacy",
      privacyNoticeVersion: "2026-09",
    });

    const offerings = await alice.publicJoin.getOfferings(acme);
    expect(offerings.legalDocs).toEqual(saved);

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
    await expect(marco.memberships.updateIdentitySettings({ ...acme, ...identity })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    const before = await alice.memberships.getIdentitySettings(acme);
    expect(before.taxCode).toBe("");
    const bank = { iban: "IT60X0542811101000000123456", accountHolder: "Acme", bankName: "Banca" };
    await alice.memberships.updateBankTransferSettings({ ...acme, ...bank });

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
    await alice.memberships.updateIdentitySettings({ ...acme, ...identity, taxCode: " 90012340567 " });
    expect(await alice.memberships.getIdentitySettings(acme)).toEqual(identity);
    const issued = await pay();
    // Emptying a field clears it; the other settings stay.
    await alice.memberships.updateIdentitySettings({
      ...acme,
      ...before,
      legalAddress: "Molo 9, Bari",
      taxCode: "91111111111",
    });
    expect(await alice.memberships.getIdentitySettings(acme)).toEqual({
      ...before,
      legalAddress: "Molo 9, Bari",
      taxCode: "91111111111",
    });
    expect(await alice.memberships.getBankTransferSettings(acme)).toEqual(bank);

    expect(await issued()).toEqual(identity);
    // Issued before the club had a tax code: it prints the one there is now.
    expect(await early()).toMatchObject({ legalAddress: "Molo 9, Bari", taxCode: "91111111111" });
    expect((await bob.memberships.getIdentitySettings({ orgSlug: "globex" })).taxCode).toBe("");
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
    const types = await alice.memberships.listCardTypes({ ...acme, activeOnly: false });
    expect(types.some((c) => c.code === "CSEN")).toBe(false);
  });
});
