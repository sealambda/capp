import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { paraglideMiddleware } from "@capp/i18n/server";
import { createRouterClient } from "@orpc/server";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { acme, key, openItems, postings, rows, scalar, signIn } from "./ledger.ts";
import { sessionCookie } from "./session.ts";

// What must not happen to people, cards and money when a join form is forged, sent twice, approved
// by two officers at once, or when something fails halfway through an approval.

type Payload = Parameters<AppRouterClient["publicJoin"]["submitRequest"]>[0]["payload"];
type Message = Parameters<ReturnType<typeof createAppContext>["email"]["send"]>[0];

let alice: AppRouterClient;
let sara: AppRouterClient;
let marco: AppRouterClient;
let anyone: AppRouterClient;
const marcoId = "pty_acme_marco";
const conflict = { code: "CONFLICT", status: 409 };
const start = new Date("2026-12-21T10:00:00Z");

const pdf = { fileName: "file.pdf", mimeType: "application/pdf" as const, base64Data: btoa("%PDF-1.4\n%%EOF") };
const applicant = (extra: Partial<Payload> = {}): Payload => ({
  firstName: "Test",
  lastName: "Applicant",
  birthDate: "1990-01-01",
  birthPlace: "Como",
  address: "Via Roma 1",
  postalCode: "22100",
  city: "Como",
  phone: "+39 333 0000000",
  email: `${key()}@example.com`,
  statuteAccepted: true,
  cards: ["CLUB"],
  ...extra,
});
const join = async (extra: Partial<Payload> = {}) =>
  (await anyone.publicJoin.submitRequest({ ...acme, payload: applicant(extra) })).requestId;
const person = (displayName: string, extra: Record<string, unknown> = {}) =>
  alice.directory.createParty({ ...acme, kind: "person", displayName, idempotencyKey: key(), ...extra });
const statusOf = (requestId: string) => scalar("select status from mem_requests where id = ?", requestId);
const named = (displayName: string) => scalar("select count(*) from dir_parties where display_name = ?", displayName);
const cardsOf = (partyId: string) =>
  rows("select season_year, card_type, valid_to, status from dir_memberships where party_id = ?", partyId);
/** A client whose emails end up in `sent` instead of the (simulated) provider. */
const recording = (cookie: string, sent: Message[]) =>
  createRouterClient(appRouter, {
    context: () => ({
      ...createAppContext(new Headers({ cookie })),
      email: { send: async (message: Message) => ({ messageId: String(sent.push(message)) }) },
    }),
  });

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  marco = await signIn("marco@example.com");
  anyone = createRouterClient(appRouter, { context: () => createAppContext(new Headers()) });
});
afterEach(() => void vi.setSystemTime(start));

describe("approving a request", () => {
  test("merging never lets the form take over a member's contacts or portal, nor wipe their record", async () => {
    const vera = await person("Vera Socia", {
      taxCode: "SCOVRE80A41C933X",
      email: "vera@example.com",
      phone: "+39 111 1111111",
      tags: ["member"],
    });
    await alice.directory.updateParty({
      ...acme,
      id: vera.id,
      memberRecord: { guardianName: "Olga Tutrice", initiative: "Open day", privacyNoticeVersion: null },
    });
    const requestId = await join({ taxCode: "scovre80a41c933x", email: "stranger@example.com", phone: "+39 666" });
    await alice.memberships.approveRequest({ ...acme, requestId, mergeIntoPartyId: vera.id });

    expect(
      await rows("select value, is_preferred from dir_party_contacts where party_id = ? order by value", vera.id),
    ).toEqual([
      { value: "+39 111 1111111", is_preferred: 1 },
      { value: "+39 666", is_preferred: 0 },
      { value: "stranger@example.com", is_preferred: 0 },
      { value: "vera@example.com", is_preferred: 1 },
    ]);
    expect(await scalar("select count(*) from invitation where email = 'stranger@example.com'")).toBe(0);
    expect((await alice.directory.getPartyProfile({ ...acme, id: vera.id })).memberRecord).toMatchObject({
      guardianName: "Olga Tutrice",
      initiative: "Open day",
    });
  });

  test("merging keeps what the person answered since the form was sent, and never turns their no into a yes", async () => {
    const day = 24 * 60 * 60_000;
    const taxCode = "MRTLNE80A41C933X";
    const lena = await person("Lena Martedi", { taxCode });
    const answer = (purposeCode: string, granted: boolean) =>
      alice.directory.updateParty({ ...acme, id: lena.id, consents: [{ purposeCode, granted }] });
    // Long ago: a yes she takes back, and a no.
    await answer("photo_video", true);
    await answer("newsletter", true);
    await answer("newsletter", false);

    vi.setSystemTime(start.getTime() + day);
    const requestId = await join({ taxCode, consents: { photo_video: true, newsletter: true, whatsapp: true } });
    vi.setSystemTime(start.getTime() + 2 * day);
    await answer("photo_video", false);
    vi.setSystemTime(start.getTime() + 3 * day);
    await alice.memberships.approveRequest({ ...acme, requestId, mergeIntoPartyId: lena.id });

    const { consents, memberRecord } = await alice.directory.getPartyProfile({ ...acme, id: lena.id });
    expect(consents.map((consent) => [consent.purposeCode, consent.granted, consent.updatedAt])).toEqual([
      ["newsletter", false, start.getTime()],
      ["photo_video", false, start.getTime() + 2 * day],
      ["whatsapp", true, start.getTime() + day],
    ]);
    expect(memberRecord?.statuteAcceptedAt).toBe(start.getTime() + day);
  });

  test("a new member is still invited to the portal", async () => {
    const requestId = await join({ email: "nuovo@example.com" });
    const { partyId } = await alice.memberships.approveRequest({ ...acme, requestId });
    expect(
      await scalar(
        `select i.email from dir_party_invitations l join invitation i on i.id = l.invitation_id where l.party_id = ?`,
        partyId,
      ),
    ).toBe("nuovo@example.com");
  });

  test("a tax code already on file adds nobody: the officer merges instead", async () => {
    const known = await person("Nota Persona", { taxCode: "PRSNTO80A41C933X" });
    const requestId = await join({ firstName: "Nota", lastName: "Ancora", taxCode: "PRSNTO80A41C933X" });
    await expect(alice.memberships.approveRequest({ ...acme, requestId })).rejects.toMatchObject({
      code: "TAX_CODE_TAKEN",
      status: 409,
    });
    expect(await named("Nota Ancora")).toBe(0);
    const merged = await alice.memberships.approveRequest({ ...acme, requestId, mergeIntoPartyId: known.id });
    expect(merged.partyId).toBe(known.id);
  });

  test("one that failed on a missing price goes through once the price is there, on the same person", async () => {
    const requestId = await join({ firstName: "Senza", lastName: "Prezzo", taxCode: "PRZSNZ80A41C933X" });
    const setPrices = (condition: string) =>
      env.DB.prepare(
        `update bk_prices set conditions_json = ? where organization_id = 'org_acme' and conditions_json like '%${condition}%'`,
      );
    await setPrices("CLUB").bind('{"cardType":"NONE"}').run();
    await expect(alice.memberships.approveRequest({ ...acme, requestId })).rejects.toMatchObject({
      code: "PRICE_NOT_FOUND",
    });
    expect(await statusOf(requestId)).toBe("submitted");
    await setPrices('"NONE"').bind('{"cardType":"CLUB"}').run();

    const { partyId } = await alice.memberships.approveRequest({ ...acme, requestId });
    expect(await named("Senza Prezzo")).toBe(1);
    expect(await openItems(partyId)).toEqual([["Tessera Club 2026", 2000, 2000]]);
  });

  test("one that failed after the charge is finished the next day, without charging twice", async () => {
    const requestId = await join({
      firstName: "Meta",
      lastName: "Strada",
      seasonYear: 2027,
      medicalCert: { issuedOn: "2026-12-01" },
    });
    await env.DB.exec(
      "create trigger halfway before insert on mem_member_records begin select raise(abort, 'HALFWAY'); end",
    );
    await expect(alice.memberships.approveRequest({ ...acme, requestId })).rejects.toThrow();
    await env.DB.exec("drop trigger halfway");
    expect(await statusOf(requestId)).toBe("submitted");

    // The charge is in the books: turning the applicant down, or charging someone else, would strand it.
    await expect(alice.memberships.rejectRequest({ ...acme, requestId, reason: "no" })).rejects.toMatchObject(conflict);
    const other = await person("Altra Persona");
    await expect(
      alice.memberships.approveRequest({ ...acme, requestId, mergeIntoPartyId: other.id }),
    ).rejects.toMatchObject(conflict);

    vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
    const { partyId, totalDueCents } = await sara.memberships.approveRequest({ ...acme, requestId });
    expect(totalDueCents).toBe(2000);
    expect(await named("Meta Strada")).toBe(1);
    expect(await cardsOf(partyId)).toHaveLength(1);
    expect(await scalar("select count(*) from mem_medical_certificates where party_id = ?", partyId)).toBe(1);
    expect(await statusOf(requestId)).toBe("approved");
  });

  test("a season that is over by the time an officer looks adds nobody", async () => {
    const requestId = await join({
      firstName: "Tardi",
      lastName: "Arrivata",
      seasonYear: 2026,
      cards: ["CLUB"],
    });
    vi.setSystemTime(new Date("2027-01-04T10:00:00Z"));
    // Two weeks on, the session from `beforeAll` has expired.
    const officer = await signIn("alice@example.com");
    await expect(officer.memberships.approveRequest({ ...acme, requestId })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await named("Tardi Arrivata")).toBe(0);
  });

  test("two officers at once: one decision, and the books agree with it", async () => {
    for (const [index, second] of (["approve", "reject", "approve", "reject"] as const).entries()) {
      const requestId = await join({ firstName: "Gara", lastName: `Numero ${index}` });
      const results = await Promise.allSettled([
        alice.memberships.approveRequest({ ...acme, requestId }),
        second === "approve"
          ? sara.memberships.approveRequest({ ...acme, requestId })
          : sara.memberships.rejectRequest({ ...acme, requestId, reason: "no" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: conflict });
      const approved = (await statusOf(requestId)) === "approved";
      expect(await named(`Gara Numero ${index}`)).toBe(approved ? 1 : 0);
    }
  });

  test("a review that died halfway holds the request for a minute, not for good", async () => {
    const requestId = await join();
    const claimed = env.DB.prepare("update mem_requests set reviewed_at = ? where id = ?");
    await claimed.bind(start.getTime() - 30_000, requestId).run();
    await expect(alice.memberships.approveRequest({ ...acme, requestId })).rejects.toMatchObject(conflict);
    await claimed.bind(start.getTime() - 61_000, requestId).run();
    await alice.memberships.approveRequest({ ...acme, requestId });
    expect(await statusOf(requestId)).toBe("approved");
  });

  test("turning a request down deletes the documents that came with it", async () => {
    const requestId = await join({ signedPdf: pdf, medicalCert: { issuedOn: "2026-12-01" } });
    const stored = async () =>
      (await env.BUCKET.list({ prefix: `org/org_acme/requests/${requestId}/` })).objects.length;
    expect(await stored()).toBe(1);
    await alice.memberships.rejectRequest({ ...acme, requestId, reason: "Dati incompleti" });
    expect(await stored()).toBe(0);
    const [row] = (await alice.memberships.listRequests({ ...acme, status: "rejected" })).filter(
      (request) => request.id === requestId,
    );
    expect(row).toMatchObject({ hasSignedPdf: false, medicalCertIssuedOn: null, rejectionReason: "Dati incompleti" });
  });
});

describe("files and private data", () => {
  const stored = async (prefix: string) =>
    (await env.BUCKET.list({ prefix: `org/org_acme/${prefix}` })).objects.map((object) => object.key);

  test("the same form sent twice at once is one request, and leaves no file of the other", async () => {
    const before = await stored("requests/");
    const idempotencyKey = key();
    const payload = applicant({ signedPdf: pdf, medicalCert: { issuedOn: "2026-12-01" } });
    const answers = await Promise.all(
      Array.from({ length: 3 }, () => anyone.publicJoin.submitRequest({ ...acme, idempotencyKey, payload })),
    );
    const [requestId, ...others] = new Set(answers.map((answer) => answer.requestId));
    expect(others).toEqual([]);
    const added = (await stored("requests/")).filter((name) => !before.includes(name));
    expect(added).toHaveLength(1);
    expect(added.every((name) => name.includes(`/${requestId}/`))).toBe(true);
  });

  test("a form that is refused, or fails to be saved, leaves no file behind", async () => {
    const before = await stored("");
    const refused = { code: "BAD_REQUEST" };
    await expect(join({ signedPdf: pdf, medicalCert: { issuedOn: "2027-06-01" } })).rejects.toMatchObject(refused);
    // capp keeps no certificate files: a site that sends one is told.
    const withFile = { ...pdf, issuedOn: "2026-12-01" };
    await expect(join({ signedPdf: pdf, medicalCert: withFile })).rejects.toMatchObject(refused);
    await env.DB.exec("create trigger full before insert on mem_requests begin select raise(abort, 'FULL'); end");
    await expect(join({ signedPdf: pdf })).rejects.toThrow();
    await env.DB.exec("drop trigger full");
    expect(await stored("")).toEqual(before);
  });

  test("officers delete a certificate for good, wherever its file is named", async () => {
    const requestId = await join({ medicalCert: { issuedOn: "2026-12-01" } });
    // As requests came before capp kept dates alone.
    const file = `requests/${requestId}/medical-cert.pdf`;
    await env.BUCKET.put(`org/org_acme/${file}`, "%PDF-1.4");
    await env.DB.prepare(
      "update mem_requests set medical_cert_storage_key = ?, medical_cert_file_name = ? where id = ?",
    )
      .bind(file, "vecchio.pdf", requestId)
      .run();
    const { partyId } = await alice.memberships.approveRequest({ ...acme, requestId });
    const certId = String(await scalar("select id from mem_medical_certificates where party_id = ?", partyId));
    expect((await alice.memberships.downloadMedicalCert({ ...acme, certId })).body.name).toBe("vecchio.pdf");

    await expect(marco.memberships.deleteMedicalCert({ ...acme, certId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await alice.memberships.deleteMedicalCert({ ...acme, certId });
    expect(await stored(`requests/${requestId}/`)).toEqual([]);
    expect((await alice.memberships.listRequests(acme)).find(({ id }) => id === requestId)).toMatchObject({
      hasMedicalCertFile: false,
      medicalCertIssuedOn: null,
    });
    await expect(alice.memberships.deleteMedicalCert({ ...acme, certId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("erasing a person keeps their name, tax code and accounts, and nothing else about them", async () => {
    const [email, taxCode] = ["dimenticata@example.com", "DMNTCT80A41C933X"];
    const requestId = await join({
      firstName: "Diana",
      lastName: "Dimenticata",
      taxCode,
      email,
      consents: { photo_video: true },
      signedPdf: pdf,
      medicalCert: { issuedOn: "2026-12-01" },
    });
    const { partyId } = await alice.memberships.approveRequest({ ...acme, requestId });
    // One turned down that only looked like her, and one still waiting for an officer.
    const refused = await join({ taxCode, email });
    await alice.memberships.rejectRequest({ ...acme, requestId: refused, reason: "Doppia" });
    const waiting = await join({ taxCode, email });
    await alice.directory.updateParty({ ...acme, id: partyId, notes: "Allergica", crmTags: ["regata"] });
    await alice.memberships.recordMedicalCert({ ...acme, partyId, issuedOn: "2026-12-02" });

    const erase = (client: AppRouterClient) => client.memberships.erasePerson({ ...acme, partyId });
    await expect(erase(marco)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Marco still signs in, and she was invited when she was approved: that comes first.
    await expect(alice.memberships.erasePerson({ ...acme, partyId: marcoId })).rejects.toMatchObject(conflict);
    await expect(erase(alice)).rejects.toMatchObject(conflict);
    await alice.directory.revokeStaffAccess({ ...acme, id: partyId });
    const charged = await openItems(partyId);
    await erase(alice);

    const profile = await alice.directory.getPartyProfile({ ...acme, id: partyId });
    expect(profile).toMatchObject({
      displayName: "Diana Dimenticata",
      taxCode,
      active: false,
      email: null,
      phone: null,
      birthDate: null,
      birthPlace: null,
      notes: null,
      crmTags: [],
      contacts: [],
      addresses: [],
      consents: [],
      memberRecord: null,
      medicalCert: { status: "missing" },
    });
    expect(profile.memberships).toHaveLength(1);
    expect(await openItems(partyId)).toEqual(charged);
    expect([await statusOf(requestId), await statusOf(refused), await statusOf(waiting)]).toEqual([
      undefined,
      undefined,
      "submitted",
    ]);
    expect(await stored(`requests/${requestId}/`)).toEqual([]);
    expect(await stored(`medical-certs/${partyId}/`)).toEqual([]);
    expect(await scalar("select count(*) from invitation where email = ?", email)).toBe(0);
  });
});

describe("seasons and cards", () => {
  test("a season that is over or decades away is refused at the door, and nothing is stored", async () => {
    const before = await scalar("select count(*) from mem_requests");
    for (const seasonYear of [2025, 2028, 2100]) {
      await expect(join({ seasonYear })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await scalar("select count(*) from mem_requests")).toBe(before);
    const renewal = { ...acme, seasonYear: 2100, cards: ["CLUB"], idempotencyKey: key() };
    await expect(marco.portal.renewMembership(renewal)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  test("a renewal sent again the next day is the same renewal; the same card is never sold twice", async () => {
    const renewal = { ...acme, seasonYear: 2026, cards: ["CLUB"], idempotencyKey: key() };
    const first = await marco.portal.renewMembership(renewal);
    vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
    const again = await marco.portal.renewMembership(renewal);
    expect(again.operation.id).toBe(first.operation.id);
    expect(again.totalDueCents).toBe(first.totalDueCents);

    // Bought in December "for 2026", the card lasts until August 2027: that is the 2027 card.
    expect(await cardsOf(marcoId)).toEqual([
      { season_year: 2026, card_type: "CLUB", valid_to: "2027-08-31", status: "pending_payment" },
    ]);
    await expect(
      marco.portal.renewMembership({ ...renewal, seasonYear: 2027, idempotencyKey: key() }),
    ).rejects.toMatchObject({ code: "DUPLICATE_MEMBERSHIP", status: 409 });
    const dashboard = await marco.portal.getDashboard(acme);
    expect(dashboard.linked && dashboard.cardCatalog.find((card) => card.isBase)?.alreadyHeld).toBe(true);
    // And it is the base card a 2027 add-on needs.
    await marco.portal.renewMembership({ ...renewal, seasonYear: 2027, cards: ["FIV"], idempotencyKey: key() });
  });

  test("a cancelled base card is not one an add-on can stand on", async () => {
    // Someone of their own, whose only base card is the one cancelled here.
    const renewal = { ...acme, seasonYear: 2027, cards: ["CLUB"], idempotencyKey: key() };
    await env.DB.prepare("update dir_parties set user_id = null where id = ?").bind(marcoId).run();
    const { id } = await person("Marco Bis");
    await env.DB.prepare(
      "update dir_parties set user_id = (select id from user where email = 'marco@example.com') where id = ?",
    )
      .bind(id)
      .run();
    try {
      const { operation } = await marco.portal.renewMembership(renewal);
      await marco.portal.cancelUnpaidRenewal({ ...acme, operationId: operation.id });
      expect((await cardsOf(id)).map((card) => card.status)).toEqual(["voided"]);
      await expect(
        marco.portal.renewMembership({ ...renewal, cards: ["FIV"], idempotencyKey: key() }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      // The base card itself can be bought again.
      await marco.portal.renewMembership({ ...renewal, idempotencyKey: key() });
    } finally {
      await env.DB.prepare("update dir_parties set user_id = null where id = ?").bind(id).run();
      await env.DB.prepare(
        "update dir_parties set user_id = (select id from user where email = 'marco@example.com') where id = ?",
      )
        .bind(marcoId)
        .run();
    }
  });

  test("writing off an unpaid card does not make it valid", async () => {
    const requestId = await join({ cards: ["CLUB", "UISP"], seasonYear: 2027 });
    const { partyId } = await alice.memberships.approveRequest({ ...acme, requestId });
    const items = await rows<{ id: string }>("select id from bk_open_items where party_id = ?", partyId);
    await alice.bookkeeping.submitOperation({
      ...acme,
      recipeId: "write_off",
      idempotencyKey: key(),
      input: {
        party: partyId,
        date: "2026-12-21",
        openItems: items.map((item) => item.id),
        boardResolutionRef: "CD 12/2026",
      },
    });
    expect((await openItems(partyId)).map(([, , open]) => open)).toEqual([0, 0]);
    expect((await cardsOf(partyId)).map((card) => card.status)).toEqual(["pending_payment", "pending_payment"]);
    const toIssue = await alice.memberships.listFederationCards({ ...acme, status: "to_issue" });
    expect(toIssue.filter((card) => card.partyId === partyId)).toEqual([]);
  });
});

test("a member who changes one part of their profile keeps the others", async () => {
  const mine = async () => {
    const dashboard = await marco.portal.getDashboard(acme);
    if (!dashboard.linked) throw new Error("Marco has no party");
    const { contacts, addresses } = dashboard;
    return { contacts: contacts.map(({ value }) => value), streets: addresses.map(({ street }) => street) };
  };
  const email = { channel: "email" as const, value: "marco@example.com", label: "personal", isPreferred: true };
  const phone = { channel: "phone" as const, value: "+39 555 1", label: "mobile", isPreferred: true };
  const home = (street: string) => [{ label: "residence", street, city: "Como", country: "IT", isPrimary: true }];
  await marco.portal.updateProfile({ ...acme, contacts: [email, phone], addresses: home("Via Vecchia 1") });
  const before = await mine();
  expect(before).toEqual({ contacts: expect.arrayContaining([email.value, phone.value]), streets: ["Via Vecchia 1"] });
  await marco.portal.updateProfile({ ...acme, consents: [{ purposeCode: "photo_video", granted: true }] });
  expect(await mine()).toEqual(before);
  await marco.portal.updateProfile({ ...acme, addresses: home("Via Nuova 2") });
  expect(await mine()).toEqual({ ...before, streets: ["Via Nuova 2"] });
  // Emptied on purpose is not the same as left out.
  await marco.portal.updateProfile({ ...acme, addresses: [] });
  expect(await mine()).toEqual({ ...before, streets: [] });
});

test("emails about a request or a certificate are in their reader's language, not the officer's", async () => {
  const sent: Message[] = [];
  const officer = recording(await sessionCookie("alice@example.com"), sent);
  const inItalian = <T>(work: () => Promise<T>) => {
    const headers = { cookie: "PARAGLIDE_LOCALE=it" };
    return paraglideMiddleware(new Request("http://localhost:3000/", { headers }), async () =>
      Response.json(await work()),
    ).then((response) => response.json() as Promise<T>);
  };
  const subjectTo = (to: string) => sent.findLast((message) => message.to === to)?.subject ?? "";

  const [approved, rejected] = ["approvata@example.com", "rifiutata@example.com"];
  await officer.memberships.approveRequest({ ...acme, requestId: await inItalian(() => join({ email: approved })) });
  expect(subjectTo(approved)).toMatch(/^Richiesta tesseramento approvata/);
  const requestId = await inItalian(() => join({ email: rejected }));
  await officer.memberships.rejectRequest({ ...acme, requestId, reason: "Incompleta" });
  expect(subjectTo(rejected)).toMatch(/^Aggiornamento richiesta tesseramento/);

  await env.DB.prepare("update user set locale = 'it' where email = 'marco@example.com'").run();
  const cert = await marco.memberships.recordMedicalCert({ ...acme, partyId: marcoId, issuedOn: "2026-12-01" });
  const review = { ...acme, certId: cert.id, decision: "approved" as const };
  await officer.memberships.reviewMedicalCert(review);
  const italian = subjectTo("marco@example.com");
  await env.DB.prepare("update user set locale = 'en' where email = 'marco@example.com'").run();
  await officer.memberships.reviewMedicalCert(review);
  expect(italian).not.toBe("");
  expect(subjectTo("marco@example.com")).not.toBe(italian);
});

describe("the public form's limits", () => {
  const tooMany = { code: "TOO_MANY_REQUESTS", status: 429 };

  test("one address gets a handful of emails an hour", async () => {
    const email = "bersaglio@example.com";
    for (let i = 0; i < 5; i++) await join({ email });
    const stored = () => scalar("select count(*) from mem_requests where applicant_payload_json like ?", `%${email}%`);
    await expect(join({ email })).rejects.toMatchObject(tooMany);
    expect(await stored()).toBe(5);
    vi.setSystemTime(new Date(start.getTime() + 61 * 60_000));
    await join({ email });
    expect(await stored()).toBe(6);
  });

  test("one network sends a room full of forms an hour, however many IPv6 addresses it has", async () => {
    const from = (ip: string) =>
      createRouterClient(appRouter, { context: () => createAppContext(new Headers({ "cf-connecting-ip": ip })) });
    const post = (ip: string) => from(ip).publicJoin.submitRequest({ ...acme, payload: applicant() });
    const results = await Promise.allSettled(Array.from({ length: 32 }, (_, i) => post(`2001:db8:1:2::${i + 1}`)));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(30);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: tooMany });
    await post("203.0.113.7");
  });
});

test("two officers saving different settings at once both keep theirs", async () => {
  const metadata = () => scalar("select metadata from organization where id = 'org_acme'");
  const bank = { iban: "IT60X0542811101000000123456", accountHolder: 'Acme\'s "ASD"', bankName: "Banca" };
  const docs = { statuteUrl: "https://example.org/statuto", privacyPolicyUrl: "", privacyNoticeVersion: "" };
  await env.DB.prepare("update organization set metadata = ? where id = 'org_acme'")
    .bind(JSON.stringify({ other: [1], bookkeeping: { taxCode: "95000000000" } }))
    .run();
  await Promise.all([
    alice.memberships.updateClubSettings({ ...acme, bankTransfer: bank }),
    alice.memberships.updateClubSettings({ ...acme, legalDocs: docs }),
  ]);
  expect(JSON.parse(String(await metadata()))).toEqual({
    other: [1],
    bookkeeping: { taxCode: "95000000000", bankTransfer: bank, legalDocs: docs },
  });
  // What an organization starts with, or what a bad import leaves, is no reason to refuse.
  for (const broken of [null, "not json", "[]", '{"bookkeeping":"x"}']) {
    await env.DB.prepare("update organization set metadata = ? where id = 'org_acme'").bind(broken).run();
    await alice.memberships.updateClubSettings({ ...acme, bankTransfer: bank });
    expect(JSON.parse(String(await metadata()))).toEqual({ bookkeeping: { bankTransfer: bank } });
  }
});

test("a card only the staff give: an instructor pays for it, the federation gets it all, nobody can ask for it", async () => {
  await alice.memberships.createCardType({
    ...acme,
    code: "FORMAZIONE_EXTRA",
    name: "Card formazione extra",
    requestable: false,
  });
  const { federations } = await alice.bookkeeping.getPickers(acme);
  const uisp = federations.find((party) => party.code === "UISP")?.id ?? "";
  await alice.bookkeeping.createPrice({
    ...acme,
    code: "FORMAZIONE-EXTRA-2026",
    name: "Card formazione extra 2026",
    tags: ["tessera"],
    conditions: { cardType: "FORMAZIONE_EXTRA" },
    defaultAccountCode: "4010",
    grossAmountCents: 1500,
    shares: { [uisp]: 1500 },
    validFrom: "2026-01-01",
  });

  const offered = (await anyone.publicJoin.getOfferings(acme)).cards.map((card) => card.code);
  expect(offered).toContain("CLUB");
  expect(offered).not.toContain("FORMAZIONE");
  expect(offered).not.toContain("FORMAZIONE_EXTRA");
  const cards = ["CLUB", "FORMAZIONE_EXTRA"];
  await expect(join({ cards })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    marco.portal.renewMembership({ ...acme, seasonYear: 2026, cards, idempotencyKey: key() }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });

  const { id: instructor } = await person("Istruttrice Formata", { tags: ["instructor"] });
  const { operation } = await alice.bookkeeping.submitOperation({
    ...acme,
    recipeId: "membership",
    idempotencyKey: key(),
    input: { member: instructor, date: "2026-12-01", seasonYear: 2026, cards: ["FORMAZIONE_EXTRA"], paidNow: false },
  });
  // The club keeps nothing of it, and books nothing as its own.
  expect(await postings(operation.id)).toEqual([
    ["1200", 1500],
    ["2040", -1500],
  ]);
});
