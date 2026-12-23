import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { createRouterClient } from "@orpc/server";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { acme, createActors, key, rows, scalar, signIn } from "./ledger.ts";
import { sessionCookie } from "./session.ts";

// The directory: the address book with balances, and who among the parties may sign in —
// invitations, roles and revocations go through Better Auth for real.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivoClient: AppRouterClient;
/** Bob: audits Acme, owns Globex. */
let auditor: AppRouterClient;
let actors: ReturnType<typeof createActors>;
const ivo = "pty_acme_ivo";
const globex = { orgSlug: "globex" } as const;
const forbidden = { code: "FORBIDDEN", status: 403 };
const notFound = { code: "NOT_FOUND", status: 404 };

const person = (displayName: string, extra: Record<string, unknown> = {}) =>
  alice.directory.createParty({ ...acme, kind: "person", displayName, idempotencyKey: key(), ...extra });

beforeAll(async () => {
  await seed(createDb(env.DB));
  await env.DB.prepare(
    "insert into member (id, organization_id, user_id, role, created_at) values ('mem_acme_bob', 'org_acme', 'usr_bob', 'auditor', 0)",
  ).run();
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivoClient = await signIn("ivo@example.com");
  auditor = await signIn("bob@example.com");
  actors = createActors(alice);
});

describe("the address book", () => {
  test("lists every party with balances; a member gets their own row only", async () => {
    const anna = await actors.member("Anna Rubrica");
    await actors.post("boat_rental", {
      party: anna,
      boat: (await alice.bookkeeping.getPickers(acme)).boats.find((boat) => boat.code === "B4")?.id,
      date: "2026-06-01",
      depositCents: 20_000,
      depositMethod: "cash",
    });

    const all = await alice.directory.listParties(acme);
    expect(all.find((row) => row.id === anna)).toMatchObject({
      membership: { seasonYear: 2026, cardType: "UISP" },
      access: { status: "none" },
      balances: { receivableDueCents: 15_000, depositsHeldCents: 20_000, netPositionCents: 15_000 },
    });
    expect(all.find((row) => row.id === ivo)?.access).toEqual({ status: "active", role: "instructor" });
    expect((await alice.directory.listParties({ ...acme, tab: "members" })).map((row) => row.id)).toContain(anna);
    expect((await alice.directory.listParties({ ...acme, balance: "deposit" })).map((row) => row.id)).toEqual([anna]);
    expect((await alice.directory.listParties({ ...acme, tab: "suppliers" })).map((row) => row.displayName)).toEqual(
      expect.arrayContaining(["Cantiere Nautico Demo", "UISP"]),
    );
    // The secretary and the auditor see everyone; an instructor only themselves.
    expect(await sara.directory.listParties(acme)).toHaveLength(all.length);
    expect(await auditor.directory.listParties(acme)).toHaveLength(all.length);
    expect((await ivoClient.directory.listParties(acme)).map((row) => row.id)).toEqual([ivo]);
    expect((await ivoClient.directory.getPartyProfile({ ...acme, id: ivo })).displayName).toBe("Ivo Istruttore");
    await expect(ivoClient.directory.getPartyProfile({ ...acme, id: anna })).rejects.toMatchObject(forbidden);
  });

  test("a party is edited by officers; its tax code shows in its profile, never in lists", async () => {
    const { id } = await person("Rossi Mario", { taxCode: "RSSMRA80A01H501U" });
    await alice.directory.updateParty({
      ...acme,
      id,
      email: "Mario@Example.com",
      phone: "+39 333 1234567",
      tags: ["customer"],
      notes: "",
    });
    const profile = await sara.directory.getPartyProfile({ ...acme, id });
    expect(profile).toMatchObject({
      taxCode: "RSSMRA80A01H501U",
      email: "mario@example.com",
      phone: "+39 333 1234567",
      tags: ["customer"],
      notes: null,
      linked: false,
      access: { status: "none" },
    });
    expect((await alice.directory.listParties(acme)).find((row) => row.id === id)).not.toHaveProperty("taxCode");

    await alice.directory.updateParty({ ...acme, id, active: false });
    expect((await alice.directory.listParties(acme)).map((row) => row.id)).not.toContain(id);
    expect((await alice.directory.listParties({ ...acme, includeArchived: true })).map((row) => row.id)).toContain(id);

    await expect(ivoClient.directory.updateParty({ ...acme, id, displayName: "x" })).rejects.toMatchObject(forbidden);
    await expect(auditor.directory.updateParty({ ...acme, id, displayName: "x" })).rejects.toMatchObject(forbidden);
  });

  test("an instructor opens their own profile and balance, and nobody else's", async () => {
    const other = await actors.person("Altro Socio");
    await expect(ivoClient.directory.getPartyProfile({ ...acme, id: ivo })).resolves.toMatchObject({ id: ivo });
    await expect(ivoClient.bookkeeping.partyStatement({ ...acme, partyId: ivo })).resolves.toMatchObject({
      party: { id: ivo },
    });
    await expect(ivoClient.bookkeeping.listOperations({ ...acme, partyId: ivo, limit: 30 })).resolves.toBeDefined();
    await expect(ivoClient.directory.getPartyProfile({ ...acme, id: other })).rejects.toMatchObject(forbidden);
    await expect(ivoClient.bookkeeping.partyStatement({ ...acme, partyId: other })).rejects.toMatchObject(forbidden);
  });

  test("saving a member's details as the form sends them keeps the member tag", async () => {
    const { id: tagged } = await person("Socia Etichettata", { tags: ["member"] });
    const { tags, ...details } = await alice.directory.getPartyProfile({ ...acme, id: tagged });
    // What the profile's form submits: its own toggles (never "member"), plus the tag kept back.
    const formTags = tags.filter((tag) => tag !== "member") as ("instructor" | "staff")[];
    await alice.directory.updateParty({
      ...acme,
      id: tagged,
      kind: details.kind,
      displayName: details.displayName,
      tags: tags.includes("member") ? [...formTags, "member" as const] : formTags,
    });
    expect((await alice.directory.getPartyProfile({ ...acme, id: tagged })).tags).toEqual(["member"]);
    expect((await alice.directory.listParties({ ...acme, tab: "members" })).map((row) => row.id)).toContain(tagged);
  });

  test("a search takes _ and % as they are typed", async () => {
    const { id } = await person("A_B Vele");
    await person("AXB Vele");
    const found = await alice.directory.resolveParty({ ...acme, query: "a_b" });
    expect(found.candidates.map((candidate) => candidate.id)).toEqual([id]);
    expect((await alice.directory.resolveParty({ ...acme, query: "%" })).candidates).toEqual([]);
    // Typed in lower case, stored in capitals, with letters SQLite does not fold on its own.
    const { id: capitals } = await person("NICOLÒ MACRÌ");
    expect((await alice.directory.resolveParty({ ...acme, query: "nicolò" })).candidates[0]?.id).toBe(capitals);
  });

  test("a search takes a name longer than a LIKE pattern may be", async () => {
    const displayName = "Associazione Sportiva Dilettantistica Circolo Velico Lago di Como";
    const { id } = await person(displayName);
    const found = await alice.directory.resolveParty({ ...acme, query: displayName });
    expect(found.candidates.map((candidate) => candidate.id)).toEqual([id]);
    await expect(alice.bookkeeping.books.journal({ ...acme, year: 2026, q: displayName })).resolves.toBeDefined();
  });

  test("a tax code belongs to one person: a second one with it is refused, and nothing of theirs is kept", async () => {
    const taxCode = "DPPDPP80A01C933X";
    await person("Prima Persona", { taxCode });
    const taken = { code: "TAX_CODE_TAKEN", status: 409 };
    await expect(person("Seconda Persona", { taxCode, email: "seconda@example.com" })).rejects.toMatchObject(taken);
    expect(await scalar("select count(*) from dir_parties where display_name = 'Seconda Persona'")).toBe(0);

    const { id } = await person("Vecchio Nome", { taxCode: "VCCNMO80A01C933X", phone: "+39 1" });
    const identifiers = [{ kind: "codice_fiscale" as const, value: taxCode, isPrimary: true }];
    for (const change of [{ taxCode }, { identifiers }]) {
      await expect(
        alice.directory.updateParty({ ...acme, id, displayName: "Nuovo Nome", phone: "+39 2", ...change }),
      ).rejects.toMatchObject(taken);
    }
    expect(await alice.directory.getPartyProfile({ ...acme, id })).toMatchObject({
      displayName: "Vecchio Nome",
      phone: "+39 1",
      taxCode: "VCCNMO80A01C933X",
    });
  });

  test("a federation added by hand gets its own card, from the card type to the number to register", async () => {
    const federation = (displayName: string, code?: string) =>
      alice.directory.createParty({
        ...acme,
        kind: "organization",
        displayName,
        tags: ["federation"],
        ...(code ? { code } : {}),
        idempotencyKey: key(),
      });
    const { id } = await federation("Federazione Canottaggio", "fic");
    expect((await alice.bookkeeping.getPickers(acme)).federations).toContainEqual(
      expect.objectContaining({ id, code: "FIC" }),
    );

    await alice.memberships.createCardType({ ...acme, code: "FIC", name: "FIC", federationPartyCode: "FIC" });
    await alice.bookkeeping.createPrice({
      ...acme,
      code: "TESSERA-FIC-2026",
      name: "Tessera FIC 2026",
      defaultAccountCode: "4010",
      grossAmountCents: 3000,
      validFrom: "2026-01-01",
      tags: ["tessera"],
      conditions: { cardType: "FIC" },
      shares: { [id]: 2000 },
    });
    const member = await actors.person("Socio Canottiere");
    await actors.post("membership", {
      member,
      date: "2026-06-01",
      seasonYear: 2026,
      cards: ["FIC"],
      paidNow: true,
      paymentMethod: "cash",
    });
    expect(await alice.memberships.listFederationCards(acme)).toContainEqual(
      expect.objectContaining({ partyId: member, cardType: "FIC", federationStatus: "to_issue" }),
    );

    // One added before it could have a code gets it later; from then on the code is for good.
    const { id: older } = await federation("Federazione Senza Codice");
    const taken = { code: "PARTY_CODE_TAKEN", status: 409 };
    await expect(federation("Doppione", "FIC")).rejects.toMatchObject(taken);
    await expect(alice.directory.updateParty({ ...acme, id: older, code: "FIC" })).rejects.toMatchObject(taken);
    await alice.directory.updateParty({ ...acme, id: older, code: "FSC" });
    await expect(alice.directory.updateParty({ ...acme, id: older, code: "ALTRO" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect((await alice.directory.getPartyProfile({ ...acme, id: older })).code).toBe("FSC");
    // An instructor may add a person, but not name a counterparty.
    await expect(
      ivoClient.directory.createParty({
        ...acme,
        kind: "organization",
        displayName: "Ente",
        code: "ENTE",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(forbidden);
  });

  test("another organization's directory does not exist for you", async () => {
    await expect(auditor.directory.listParties(globex)).resolves.toBeDefined();
    await expect(auditor.directory.getPartyProfile({ ...globex, id: ivo })).rejects.toMatchObject(notFound);
    await expect(auditor.directory.updateParty({ ...globex, id: ivo, displayName: "x" })).rejects.toMatchObject(
      notFound,
    );
    await expect(auditor.directory.revokeStaffAccess({ ...globex, id: ivo })).rejects.toMatchObject(notFound);
    await expect(auditor.bookkeeping.partyStatement({ ...globex, partyId: ivo })).rejects.toMatchObject(notFound);
    expect((await auditor.directory.listParties(globex)).map((row) => row.id)).not.toContain(ivo);
  });
});

describe("dashboard access", () => {
  test("an invitation sent from the directory links the new login to its party on acceptance", async () => {
    const { id: party } = await person("Paola Nuova", { tags: ["instructor"] });
    const email = "paola@example.com";
    const { invitationId } = await alice.directory.inviteStaff({ ...acme, id: party, email, role: "instructor" });
    expect((await alice.directory.getPartyProfile({ ...acme, id: party })).access).toMatchObject({
      status: "invited",
      email,
      role: "instructor",
    });
    expect((await alice.directory.listParties({ ...acme, tab: "staff" })).map((row) => row.id)).toContain(party);
    await expect(alice.directory.inviteStaff({ ...acme, id: party, email, role: "instructor" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await alice.directory.resendStaffInvite({ ...acme, id: party })).invitationId).toBe(invitationId);
    // The same address for someone else is refused, not quietly answered with Paola's invitation.
    const { id: namesake } = await person("Paola Omonima");
    await expect(alice.directory.inviteStaff({ ...acme, id: namesake, email, role: "auditor" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect((await alice.directory.getPartyProfile({ ...acme, id: namesake })).access).toEqual({ status: "none" });

    const { auth } = createAppContext(new Headers());
    await auth.api.signUpEmail({ body: { email, password: "correct horse battery", name: "Paola" } });
    const cookie = await sessionCookie(email, "correct horse battery");
    await auth.api.acceptInvitation({ headers: new Headers({ cookie }), body: { invitationId } });

    expect(await scalar("select user_id is not null from dir_parties where id = ?", party)).toBe(1);
    expect(await scalar("select count(*) from dir_party_invitations where party_id = ?", party)).toBe(0);
    const client = clientFor(cookie);
    expect((await client.bookkeeping.getPickers(acme)).self?.id).toBe(party);
    expect((await client.directory.listParties(acme)).map((row) => row.id)).toEqual([party]);
    expect((await alice.directory.getPartyProfile({ ...acme, id: party })).access).toEqual({
      status: "active",
      role: "instructor",
    });
  });

  test("a waiting invitation can be cancelled; an existing member can be linked instead", async () => {
    const { id: party } = await person("Carla Annullata");
    await sara.directory.inviteStaff({ ...acme, id: party, email: "carla@example.com", role: "auditor" });
    // While it waits no other login is linked: the invitation would stay alive behind it.
    await expect(
      alice.directory.linkExistingUser({ ...acme, id: party, email: "sara@example.com" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await sara.directory.cancelStaffInvite({ ...acme, id: party });
    expect((await sara.directory.getPartyProfile({ ...acme, id: party })).access).toEqual({ status: "none" });
    expect(await scalar("select status from invitation where email = 'carla@example.com'")).toBe("canceled");

    const { id: saraParty } = await person("Sara Segretaria");
    await alice.directory.linkExistingUser({ ...acme, id: saraParty, email: "sara@example.com" });
    expect((await sara.bookkeeping.getPickers(acme)).self?.id).toBe(saraParty);
    // A link made to the wrong person is undone without taking the login out of the organization.
    await alice.directory.unlinkUser({ ...acme, id: saraParty });
    expect((await alice.directory.getPartyProfile({ ...acme, id: saraParty })).access).toEqual({ status: "none" });
    expect((await sara.bookkeeping.getPickers(acme)).self).toBeFalsy();
    expect(
      await scalar(
        "select count(*) from member where user_id = (select id from user where email = ?)",
        "sara@example.com",
      ),
    ).toBe(1);
    await expect(alice.directory.unlinkUser({ ...acme, id: saraParty })).rejects.toMatchObject(notFound);
    await alice.directory.linkExistingUser({ ...acme, id: saraParty, email: "sara@example.com" });
    await expect(
      alice.directory.linkExistingUser({ ...acme, id: party, email: "sara@example.com" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      alice.directory.linkExistingUser({ ...acme, id: party, email: "nobody@example.com" }),
    ).rejects.toMatchObject(notFound);
  });

  test("the secretary cannot hand out owner or admin access, nor touch an owner's", async () => {
    const { id: party } = await person("Oscar Ambizioso");
    for (const role of ["owner", "admin"] as const) {
      await expect(
        sara.directory.inviteStaff({ ...acme, id: party, email: "oscar@example.com", role }),
      ).rejects.toMatchObject(forbidden);
    }
    const { id: aliceParty } = await person("Alice Tesoriera", { userEmail: "alice@example.com" });
    await expect(sara.directory.updateStaffRole({ ...acme, id: aliceParty, role: "member" })).rejects.toMatchObject(
      forbidden,
    );
    await expect(sara.directory.revokeStaffAccess({ ...acme, id: aliceParty })).rejects.toMatchObject(forbidden);
    await expect(sara.directory.unlinkUser({ ...acme, id: aliceParty })).rejects.toMatchObject(forbidden);
    await expect(sara.directory.updateStaffRole({ ...acme, id: ivo, role: "admin" })).rejects.toMatchObject(forbidden);
    await expect(ivoClient.directory.revokeStaffAccess({ ...acme, id: ivo })).rejects.toMatchObject(forbidden);
  });

  test("Better Auth's own endpoints keep the same ceiling", async () => {
    const { auth } = createAppContext(new Headers());
    const headers = new Headers({ cookie: await sessionCookie("sara@example.com") });
    const organizationId = "org_acme";
    const invite = (role: "admin" | "member") =>
      auth.api.createInvitation({ headers, body: { email: "scala@example.com", role, organizationId } });
    await expect(invite("admin")).rejects.toMatchObject({ statusCode: 403 });
    await expect(invite("member")).resolves.toMatchObject({ role: "member" });

    // Roles and removals go through the directory: the endpoints are not served at all.
    for (const path of ["update-member-role", "remove-member"]) {
      const response = await auth.handler(
        new Request(`http://localhost:3000/api/auth/organization/${path}`, {
          method: "POST",
          headers: {
            cookie: headers.get("cookie") ?? "",
            "content-type": "application/json",
            origin: "http://localhost:3000",
          },
          body: JSON.stringify({
            memberId: "mem_acme_bob",
            memberIdOrEmail: "mem_acme_bob",
            role: "admin",
            organizationId,
          }),
        }),
      );
      expect(response.status).toBe(404);
    }
    expect(await scalar("select role from member where id = 'mem_acme_bob'")).toBe("auditor");
  });

  test("an accepted invitation never moves a link that is already there", async () => {
    const { auth } = createAppContext(new Headers());
    const password = "correct horse battery";
    /** Invites a new person, who signs up; `accept` then takes the invitation. */
    const invited = async (name: string, email: string) => {
      const { id } = await person(name);
      const { invitationId } = await alice.directory.inviteStaff({ ...acme, id, email, role: "member" });
      await auth.api.signUpEmail({ body: { email, password, name } });
      const headers = new Headers({ cookie: await sessionCookie(email, password) });
      const userId = String(await scalar("select id from user where email = ?", email));
      return { id, userId, accept: () => auth.api.acceptInvitation({ headers, body: { invitationId } }) };
    };
    const link = (party: string, userId: string) =>
      env.DB.prepare("update dir_parties set user_id = ? where id = ?").bind(userId, party).run();
    const userOf = (party: string) => scalar("select user_id from dir_parties where id = ?", party);
    const links = (party: string) => scalar("select count(*) from dir_party_invitations where party_id = ?", party);

    // The login became another person's meanwhile: the invited party stays without one.
    const dario = await invited("Dario Doppio", "dario@example.com");
    const { id: other } = await person("Dario Altro");
    await link(other, dario.userId);
    await dario.accept();
    expect(await userOf(dario.id)).toBeNull();
    expect(await userOf(other)).toBe(dario.userId);
    expect(await links(dario.id)).toBe(0);

    // The party got a login while its invitation was waiting: it keeps that one.
    const elena = await invited("Elena Presa", "elena@example.com");
    await link(elena.id, "usr_bob");
    await elena.accept();
    expect(await userOf(elena.id)).toBe("usr_bob");
    expect(await links(elena.id)).toBe(0);
    await env.DB.prepare("update dir_parties set user_id = null where id = ?").bind(elena.id).run();
  });

  test("the only owner can be neither demoted nor removed", async () => {
    const aliceParty = String(await scalar("select id from dir_parties where user_id = 'usr_alice'"));
    await expect(alice.directory.updateStaffRole({ ...acme, id: aliceParty, role: "admin" })).rejects.toMatchObject({
      code: "LAST_OWNER",
      status: 409,
    });
    await expect(alice.directory.revokeStaffAccess({ ...acme, id: aliceParty })).rejects.toMatchObject({
      code: "LAST_OWNER",
      status: 409,
    });
    expect(await scalar("select role from member where user_id = 'usr_alice' and organization_id = 'org_acme'")).toBe(
      "owner",
    );
  });

  test("an instructor's role changes, then their access is revoked; their history stays", async () => {
    await alice.directory.updateStaffRole({ ...acme, id: ivo, role: "auditor" });
    expect(await scalar("select role from member where user_id = 'usr_ivo' and organization_id = 'org_acme'")).toBe(
      "auditor",
    );
    await alice.directory.updateStaffRole({ ...acme, id: ivo, role: "member" });

    await actors.post("outing", {
      date: "2026-07-01",
      boat: (await alice.bookkeeping.getPickers(acme)).boats.find((boat) => boat.code === "B1")?.id,
      instructor: ivo,
      reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
      participants: [{ party: await actors.member("Allieva Storica"), paidCash: true }],
    });
    const history = async () => ({
      postings: await scalar("select count(*) from bk_postings where party_id = ?", ivo),
      logs: await scalar("select count(*) from flt_boat_logs where instructor_party_id = ?", ivo),
      items: await scalar("select count(*) from bk_open_items where party_id = ?", ivo),
    });
    const before = await history();
    await alice.directory.revokeStaffAccess({ ...acme, id: ivo });

    expect(await rows("select id from member where user_id = 'usr_ivo' and organization_id = 'org_acme'")).toEqual([]);
    expect(await scalar("select user_id from dir_parties where id = ?", ivo)).toBeNull();
    expect(await history()).toEqual(before);
    expect((await alice.directory.getPartyProfile({ ...acme, id: ivo })).access).toEqual({ status: "none" });
    await expect(ivoClient.directory.listParties(acme)).rejects.toMatchObject(forbidden);
  });
});

/** A client for a session cookie already obtained. */
const clientFor = (cookie: string): AppRouterClient =>
  createRouterClient(appRouter, { context: () => createAppContext(new Headers({ cookie })) });
