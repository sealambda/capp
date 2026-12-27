import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { createRouterClient } from "@orpc/server";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { acme, key, scalar, signIn } from "./ledger.ts";
import { sessionCookie } from "./session.ts";

// One login, several people: a parent acts for their children in the personal area, and for
// nobody else.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivo: AppRouterClient;
let marco: AppRouterClient;
const self = "pty_acme_marco";
const forbidden = { code: "FORBIDDEN", status: 403 };
const notFound = { code: "NOT_FOUND", status: 404 };

const child = async (displayName: string) =>
  (await alice.directory.createParty({ ...acme, kind: "person", displayName, idempotencyKey: key() })).id;
const grantsOf = async (id: string) => (await alice.directory.getPartyProfile({ ...acme, id })).grants;
const peopleOf = async (client: AppRouterClient) =>
  (await client.me()).organizations.find((organization) => organization.slug === "acme")?.people;
const pendingInvitations = (email: string) =>
  scalar("select count(*) from invitation where email = ? and status = 'pending'", email);

/** Signs up with that address and accepts the invitation waiting for it. */
async function accept(email: string): Promise<AppRouterClient> {
  const password = "correct horse battery";
  const { auth } = createAppContext(new Headers());
  await auth.api.signUpEmail({ body: { email, password, name: "Genitore" } });
  const headers = new Headers({ cookie: await sessionCookie(email, password) });
  const invitationId = String(
    await scalar("select id from invitation where email = ? and status = 'pending' limit 1", email),
  );
  await auth.api.acceptInvitation({ headers, body: { invitationId } });
  return createRouterClient(appRouter, { context: () => createAppContext(headers) });
}

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivo = await signIn("ivo@example.com");
  marco = await signIn("marco@example.com");
});

describe("a login that already belongs to the club", () => {
  test("acts for the children shared with it, beside itself, and stops when the grant is taken back", async () => {
    const [bea, ada] = [await child("Bea Figlia"), await child("Ada Figlia")];
    const stranger = await child("Figlio Altrui");
    await sara.directory.grantAccess({ ...acme, id: bea, email: "Marco@example.com" });
    await sara.directory.grantAccess({ ...acme, id: ada, email: "marco@example.com" });
    // Twice is once.
    await sara.directory.grantAccess({ ...acme, id: ada, email: "marco@example.com" });

    expect(await peopleOf(marco)).toEqual([
      { id: self, displayName: expect.any(String), self: true },
      { id: ada, displayName: "Ada Figlia", self: false },
      { id: bea, displayName: "Bea Figlia", self: false },
    ]);
    // One organization in the switcher, however many people.
    expect((await marco.me()).organizations).toHaveLength(1);
    expect(await grantsOf(ada)).toEqual([{ email: "marco@example.com", name: "Marco", status: "active" }]);

    // Without a person it is their own area; with one, that person's.
    expect(await marco.portal.getDashboard(acme)).toMatchObject({ party: { id: self } });
    expect(await marco.portal.getDashboard({ ...acme, partyId: ada })).toMatchObject({ party: { id: ada } });
    await expect(marco.portal.getDashboard({ ...acme, partyId: stranger })).rejects.toMatchObject(notFound);

    // Everything a member does for themselves, done for a child and kept on the child.
    const cert = await marco.memberships.recordMedicalCert({ ...acme, partyId: ada, issuedOn: "2026-05-01" });
    expect(cert.partyId).toBe(ada);
    // Theirs to say, not to approve.
    expect(cert.status).toBe("pending_review");
    // Only certificates from before capp kept dates alone have a file: theirs to open, and nothing is there.
    await expect(marco.memberships.downloadMedicalCert({ ...acme, certId: cert.id })).rejects.toMatchObject(notFound);
    const contacts = [{ channel: "phone" as const, value: "+39 333 1", label: "mobile", isPreferred: true }];
    await marco.portal.updateProfile({ ...acme, partyId: ada, contacts });
    expect(await alice.directory.getPartyProfile({ ...acme, id: ada })).toMatchObject({ phone: "+39 333 1" });
    expect((await alice.directory.getPartyProfile({ ...acme, id: bea })).phone).toBeNull();
    const seasonYear = new Date().getUTCFullYear();
    const { operation } = await marco.portal.renewMembership({
      ...acme,
      partyId: ada,
      seasonYear,
      cards: ["CLUB"],
      idempotencyKey: key(),
    });
    // A renewal is cancelled for the person it is for, not for a sibling.
    await expect(
      marco.portal.cancelUnpaidRenewal({ ...acme, partyId: bea, operationId: operation.id }),
    ).rejects.toMatchObject(forbidden);
    await marco.portal.cancelUnpaidRenewal({ ...acme, partyId: ada, operationId: operation.id });

    // The certificate is about somebody's health: other staff still cannot open it.
    await expect(ivo.memberships.downloadMedicalCert({ ...acme, certId: cert.id })).rejects.toMatchObject(forbidden);
    // Acting for someone opens the personal area only, not the club's own screens.
    await expect(marco.directory.getPartyProfile({ ...acme, id: ada })).rejects.toMatchObject(forbidden);

    await sara.directory.revokeGrant({ ...acme, id: ada, email: "marco@example.com" });
    expect(await grantsOf(ada)).toEqual([]);
    await expect(marco.portal.getDashboard({ ...acme, partyId: ada })).rejects.toMatchObject(notFound);
    await expect(marco.memberships.downloadMedicalCert({ ...acme, certId: cert.id })).rejects.toMatchObject(forbidden);
    await expect(
      marco.memberships.recordMedicalCert({ ...acme, partyId: ada, issuedOn: "2026-05-01" }),
    ).rejects.toMatchObject(forbidden);
    expect((await peopleOf(marco))?.map((person) => person.id)).toEqual([self, bea]);
  });

  test("only officers share a person, only of their own club, and never with themselves", async () => {
    const id = await child("Figlia Contesa");
    const email = "marco@example.com";
    for (const client of [ivo, marco]) {
      await expect(client.directory.grantAccess({ ...acme, id, email })).rejects.toMatchObject(forbidden);
      await expect(client.directory.revokeGrant({ ...acme, id, email })).rejects.toMatchObject(forbidden);
    }
    const bob = await signIn("bob@example.com");
    await expect(bob.directory.grantAccess({ orgSlug: "globex", id, email })).rejects.toMatchObject(notFound);
    await expect(bob.directory.grantAccess({ ...acme, id, email })).rejects.toMatchObject(forbidden);
    await expect(sara.directory.grantAccess({ ...acme, id: self, email })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(sara.directory.revokeGrant({ ...acme, id, email })).rejects.toMatchObject(notFound);
    const company = await alice.directory.createParty({
      ...acme,
      kind: "organization",
      displayName: "Ditta",
      idempotencyKey: key(),
    });
    await expect(sara.directory.grantAccess({ ...acme, id: company.id, email })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("a parent who is new to the club", () => {
  test("one invitation brings every child; withdrawing one keeps the others", async () => {
    const email = "genitore@example.com";
    const [uno, due, tre] = [await child("Figlio Uno"), await child("Figlio Due"), await child("Figlio Tre")];
    for (const id of [uno, due, tre]) await sara.directory.grantAccess({ ...acme, id, email });
    expect(await pendingInvitations(email)).toBe(1);
    expect(await grantsOf(uno)).toEqual([{ email, name: null, status: "invited" }]);
    // The children themselves are not invited: it is not their login.
    expect((await alice.directory.getPartyProfile({ ...acme, id: uno })).access).toEqual({ status: "none" });

    await sara.directory.revokeGrant({ ...acme, id: tre, email });
    expect(await pendingInvitations(email)).toBe(1);

    const parent = await accept(email);
    // They act for the children, and are neither of them.
    expect(await peopleOf(parent)).toEqual([
      { id: due, displayName: "Figlio Due", self: false },
      { id: uno, displayName: "Figlio Uno", self: false },
    ]);
    expect(await scalar("select count(*) from dir_parties where id in (?, ?) and user_id is not null", uno, due)).toBe(
      0,
    );
    expect(await parent.portal.getDashboard(acme)).toMatchObject({ linked: true, party: { id: due } });

    // Leaving the club ends every grant, so that coming back does not bring them back.
    await env.DB.prepare("delete from member where user_id = (select id from user where email = ?)").bind(email).run();
    expect(await grantsOf(uno)).toEqual([]);
  });

  test("withdrawing the last child withdraws the invitation, unless it is for more than that", async () => {
    const email = "sbagliata@example.com";
    const id = await child("Figlia Sola");
    await sara.directory.grantAccess({ ...acme, id, email });
    await sara.directory.revokeGrant({ ...acme, id, email });
    expect(await pendingInvitations(email)).toBe(0);

    // The same address is invited as itself: it keeps that invitation.
    const paola = await child("Paola Istruttrice");
    const own = "paola.genitore@example.com";
    await sara.directory.inviteStaff({ ...acme, id: paola, email: own, role: "instructor" });
    await sara.directory.grantAccess({ ...acme, id, email: own });
    await sara.directory.revokeGrant({ ...acme, id, email: own });
    expect(await pendingInvitations(own)).toBe(1);
    await sara.directory.grantAccess({ ...acme, id, email: own });
    const client = await accept(own);
    expect(await peopleOf(client)).toEqual([
      { id: paola, displayName: "Paola Istruttrice", self: true },
      { id, displayName: "Figlia Sola", self: false },
    ]);
  });
});

test("approving a minor's request lets the parent act for them; an adult's makes the login theirs", async () => {
  const email = "mamma@example.com";
  const join = async (firstName: string, birthDate: string, address = email) => {
    const { requestId } = await alice.publicJoin.submitRequest({
      ...acme,
      idempotencyKey: key(),
      payload: {
        firstName,
        lastName: "Velista",
        birthDate,
        birthPlace: "Como",
        guardianName: "Mamma Velista",
        address: "Via Volta 1",
        postalCode: "22100",
        city: "Como",
        country: "IT",
        phone: "+39 333 7654321",
        email: address,
        statuteAccepted: true,
        privacyNoticeVersion: "2026-12",
        cards: ["CLUB"],
        paymentMethodHint: "bank_transfer",
      },
    });
    return (await alice.memberships.approveRequest({ ...acme, requestId })).partyId;
  };
  const [anna, luca] = [await join("Anna", "2015-03-01"), await join("Luca", "2017-03-01")];
  expect(await pendingInvitations(email)).toBe(1);
  const parent = await accept(email);
  expect((await peopleOf(parent))?.map(({ id, self: own }) => [id, own])).toEqual([
    [anna, false],
    [luca, false],
  ]);
  // A third child, once the parent is in: no invitation to answer.
  const nina = await join("Nina", "2019-03-01");
  expect((await peopleOf(parent))?.map(({ id }) => id)).toEqual([anna, luca, nina]);

  const adult = await join("Adulto", "1990-03-01", "adulto@example.com");
  expect((await peopleOf(await accept("adulto@example.com")))?.map(({ id, self: own }) => [id, own])).toEqual([
    [adult, true],
  ]);
});
