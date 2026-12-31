import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createAppContext } from "~/server/context.ts";
import balancesCsv from "../../../docs/balances.csv?raw";
import { balancesFromCsv } from "../../../packages/core/src/directory/import-csv.ts";
import { acme, createActors, key, openItems, scalar, signIn } from "./ledger.ts";

// A club's own list of people, sent with an API key: nobody twice, nothing on file replaced,
// nobody charged or written to.

type List = Parameters<AppRouterClient["memberships"]["importPeople"]>[0]["people"];

let alice: AppRouterClient;
let site: AppRouterClient;
const sent: unknown[] = [];
const withKey = (token: string): AppRouterClient =>
  createRouterClient(appRouter, {
    context: () => ({
      ...createAppContext(new Headers({ authorization: `Bearer ${token}` })),
      email: { send: async (message) => ({ messageId: String(sent.push(message)) }) },
    }),
  });
const keyFor = async (scopes: ("directory:import" | "bk:prices:read" | "bk:treasury_ops:draft")[]) =>
  withKey((await alice.memberships.createApiKey({ ...acme, name: "elenco", scopes })).token);

const list: List = [
  {
    firstName: "Elena",
    lastName: "Prova",
    birthDate: "1985-03-04",
    birthPlace: "Lecco",
    taxCode: "PRVLNE85C44E507X",
    email: "Elena.Prova@example.com",
    phone: "+39 333 7654321",
    address: { street: "Via Lago 1", city: "Lecco", postalCode: "23900", province: "LC" },
    tags: ["member", "instructor"],
    identifiers: [{ kind: "nautical_licence", value: "CO 123", issuer: "MCTC Como", expiresOn: "2031-05-01" }],
    cards: [
      { cardType: "CLUB", seasonYear: 2027 },
      { cardType: "FIV", seasonYear: 2026, number: "F-778" },
    ],
    certificate: { kind: "agonistico", expiresOn: "2027-06-30" },
  },
  { firstName: "Teo", lastName: "Prova", birthDate: "2015-01-02", guardianName: "Elena Prova" },
];
const peopleCount = () => scalar("select count(*) from dir_parties where organization_id = 'org_acme'");

beforeAll(async () => {
  vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  site = await keyFor(["directory:import"]);
});
afterAll(() => void vi.useRealTimers());

describe("importing the club's list", () => {
  test("a trial writes nothing; the list goes in once, whole; sent again it changes nothing", async () => {
    const before = await peopleCount();
    const operations = await scalar("select count(*) from bk_operations");
    expect(await site.memberships.importPeople({ ...acme, people: list })).toMatchObject({ dryRun: true, created: 2 });
    expect(await peopleCount()).toBe(before);

    const done = await site.memberships.importPeople({ ...acme, dryRun: false, people: list });
    expect(done).toMatchObject({ dryRun: false, created: 2, updated: 0, unchanged: 0, refused: 0 });
    const id = done.people[0]?.partyId ?? "";
    const profile = await alice.directory.getPartyProfile({ ...acme, id });
    expect(profile).toMatchObject({
      displayName: "Elena Prova",
      firstName: "Elena",
      birthDate: "1985-03-04",
      taxCode: "PRVLNE85C44E507X",
      email: "elena.prova@example.com",
      phone: "+39 333 7654321",
      tags: ["member", "instructor"],
      addresses: [{ street: "Via Lago 1", city: "Lecco", isPrimary: true }],
      medicalCert: { valid: true, expiresOn: "2027-06-30" },
      consents: [],
    });
    expect(profile.identifiers).toContainEqual(
      expect.objectContaining({ kind: "nautical_licence", issuer: "MCTC Como", expiresOn: "2031-05-01" }),
    );
    expect(
      profile.memberships.map((card) => [card.cardType, card.validTo, card.status, card.externalCardNumber]),
    ).toEqual([
      ["CLUB", "2027-08-31", "active", null],
      ["FIV", "2026-12-31", "active", "F-778"],
    ]);
    const child = await alice.directory.getPartyProfile({ ...acme, id: done.people[1]?.partyId ?? "" });
    expect(child).toMatchObject({ tags: ["member"], memberRecord: { guardianName: "Elena Prova" } });

    // No charge, no email, nothing to ask the federation for.
    expect(await openItems(id)).toEqual([]);
    expect(await scalar("select count(*) from bk_operations")).toBe(operations);
    expect(sent).toEqual([]);
    const toIssue = await alice.memberships.listFederationCards({ ...acme, status: "to_issue" });
    expect(toIssue.some((card) => card.partyId === id)).toBe(false);

    const again = await site.memberships.importPeople({ ...acme, dryRun: false, people: list });
    expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 2, refused: 0 });
    expect(await peopleCount()).toBe(Number(before) + 2);
  });

  test("sent again with more in it, the list completes what it brought", async () => {
    const [elena] = list;
    if (!elena) throw new Error("The list is empty");
    const [licence] = elena.identifiers ?? [];
    const fuller = {
      ...elena,
      identifiers: [{ ...licence, kind: "nautical_licence" as const, value: "co 123", issuedOn: "2021-05-02" }],
      cards: [{ cardType: "CLUB", seasonYear: 2027, number: "C-12" }],
    };
    const send = () => site.memberships.importPeople({ ...acme, dryRun: false, people: [fuller] });
    const { people } = await send();
    expect(people[0]).toMatchObject({ status: "updated", added: ["nautical_licence issuedOn", "CLUB 2027 number"] });
    const id = people[0]?.partyId ?? "";
    const profile = await alice.directory.getPartyProfile({ ...acme, id });
    expect(profile.identifiers.filter(({ kind }) => kind === "nautical_licence")).toMatchObject([
      { value: "CO 123", issuer: "MCTC Como", issuedOn: "2021-05-02", expiresOn: "2031-05-01" },
    ]);
    expect(profile.memberships.map((card) => [card.cardType, card.status, card.externalCardNumber])).toEqual([
      ["CLUB", "active", "C-12"],
      ["FIV", "active", "F-778"],
    ]);
    expect(await send()).toMatchObject({ updated: 0, unchanged: 1 });
  });

  test("what staff wrote stays; a row that cannot be placed does not hold up the others", async () => {
    const person = createActors(alice).person;
    const known = await person("Carla Nota", { taxCode: "NTOCRL70A41C933X" });
    await alice.directory.updateParty({ ...acme, id: known, phone: "+39 111 1111111" });
    const card = { cardType: "CLUB", seasonYear: 2027 };
    const result = await site.memberships.importPeople({
      ...acme,
      dryRun: false,
      people: [
        {
          firstName: "Carla",
          lastName: "Nota",
          taxCode: "NTOCRL70A41C933X",
          phone: "+39 222 2222222",
          birthDate: "1970-01-01",
        },
        { firstName: "Carla", lastName: "Nota", taxCode: "NTOCRL70A41C933X" },
        { firstName: "Ugo", lastName: "Ignoto", cards: [{ cardType: "BOCCE", seasonYear: 2027 }] },
        { firstName: "Ada", lastName: "Socia", cards: [card] },
      ],
    });
    expect(result.people.map((row) => row.status)).toEqual(["updated", "refused", "refused", "created"]);
    expect(result.people[0]).toMatchObject({
      partyId: known,
      added: expect.arrayContaining(["birthDate"]),
      differs: ["phone"],
    });
    expect(await alice.directory.getPartyProfile({ ...acme, id: known })).toMatchObject({
      phone: "+39 111 1111111",
      birthDate: "1970-01-01",
    });

    // The card counts: she pays as a member, until it is taken away for having come by mistake.
    const ada = result.people[3]?.partyId ?? "";
    const isMember = async () =>
      (await alice.directory.resolveParty({ ...acme, query: "Ada Socia" })).candidates[0]?.isActiveMember;
    expect(await isMember()).toBe(true);
    const membershipId = String(await scalar("select id from dir_memberships where party_id = ?", ada));
    const ivo = await signIn("ivo@example.com");
    await expect(ivo.memberships.removeImportedCard({ ...acme, membershipId })).rejects.toMatchObject({ status: 403 });
    const bob = await signIn("bob@example.com");
    const elsewhere = { orgSlug: "globex", membershipId };
    await expect(bob.memberships.removeImportedCard(elsewhere)).rejects.toMatchObject({ status: 404 });
    await alice.memberships.removeImportedCard({ ...acme, membershipId });
    expect(await isMember()).toBe(false);

    // A card that was sold is not one of these: it goes with its charge.
    await createActors(alice).post("membership", {
      member: ada,
      date: "2026-12-21",
      seasonYear: 2027,
      cards: ["CLUB"],
      paidNow: true,
      paymentMethod: "cash",
    });
    const sold = String(
      await scalar("select id from dir_memberships where party_id = ? and source_operation_id is not null", ada),
    );
    await expect(alice.memberships.removeImportedCard({ ...acme, membershipId: sold })).rejects.toMatchObject({
      status: 404,
    });
  });

  test("a person goes in whole or not at all", async () => {
    await env.DB.exec("create trigger full before insert on dir_memberships begin select raise(abort, 'FULL'); end");
    const people = [{ firstName: "Mezza", lastName: "Persona", cards: [{ cardType: "CLUB", seasonYear: 2027 }] }];
    await expect(site.memberships.importPeople({ ...acme, dryRun: false, people })).rejects.toThrow();
    await env.DB.exec("drop trigger full");
    expect(await scalar("select count(*) from dir_parties where display_name = 'Mezza Persona'")).toBe(0);
  });

  test("only officers, and keys made for it, of that club", async () => {
    const people = [{ firstName: "Non", lastName: "Entra" }];
    const attempt = (client: AppRouterClient, orgSlug = "acme") =>
      client.memberships.importPeople({ orgSlug, dryRun: false, people });
    await expect(attempt(await keyFor(["bk:prices:read"]))).rejects.toMatchObject({ status: 403 });
    await expect(attempt(site, "globex")).rejects.toMatchObject({ status: 401 });
    for (const email of ["ivo@example.com", "marco@example.com"]) {
      await expect(attempt(await signIn(email))).rejects.toMatchObject({ status: 403 });
    }
    await expect(
      attempt(createRouterClient(appRouter, { context: () => createAppContext(new Headers()) })),
    ).rejects.toMatchObject({ status: 401 });
    // Nor does the key open anything else, not even what it wrote.
    await expect(site.memberships.getOfferingsApi(acme)).rejects.toMatchObject({ status: 403 });
    await expect(site.directory.listParties(acme)).rejects.toMatchObject({ status: 401 });
    expect(await scalar("select count(*) from dir_parties where display_name = 'Non Entra'")).toBe(0);
  });
});

describe("importing what is owed", () => {
  // After today, as when the list is sent before the year is over.
  const date = "2026-12-31";
  // The format we hand out, about Elena and Teo of the list above.
  const balances = balancesFromCsv(balancesCsv) as Parameters<
    AppRouterClient["memberships"]["importBalances"]
  >[0]["balances"];
  const operations = () => scalar("select count(*) from bk_operations where recipe_id = 'opening_balances'");

  test("a trial, then a draft the owner approves; then it is owed, and never twice", async () => {
    const keyed = await keyFor(["bk:treasury_ops:draft"]);
    const send = (dryRun: boolean, client = keyed) =>
      client.memberships.importBalances({ ...acme, dryRun, date, balances });

    // Companies are not in the people's list: until they are in the directory, nothing goes in.
    const early = await send(false);
    expect(early.status).toBe("refused");
    expect(early.rows.filter((row) => row.reason).map((row) => row.name)).toEqual(["Esempio Srl", "Cantiere Esempio"]);
    const organization = { ...acme, kind: "organization" as const };
    await alice.directory.createParty({
      ...organization,
      idempotencyKey: key(),
      displayName: "Esempio S.r.l.",
      vatNumber: "IT01234567890",
      tags: ["customer"],
    });
    await alice.directory.createParty({
      ...organization,
      idempotencyKey: key(),
      displayName: "Cantiere Esempio",
      tags: ["supplier"],
    });

    expect(await send(true)).toMatchObject({ status: "ready", owedToClubCents: 147_000, owedByClubCents: 60_000 });
    expect(await operations()).toBe(0);

    const [first] = balances;
    if (!first) throw new Error("The list is empty");
    const mistyped = { ...acme, dryRun: true, date, balances: [{ ...first, name: "Teo Prova" }] };
    expect(await keyed.memberships.importBalances(mistyped)).toMatchObject({
      status: "refused",
      rows: [{ onFile: "Elena Prova", reason: "This tax code is on file under another name" }],
    });

    const draft = await send(false);
    expect(draft).toMatchObject({ status: "draft", owedToClubCents: 147_000 });
    const second = await send(false);
    const elena = draft.rows[0]?.partyId ?? "";
    expect(await openItems(elena)).toEqual([]);

    await alice.bookkeeping.approveDraft({ ...acme, id: draft.operationId ?? "" });
    expect(await openItems(elena)).toHaveLength(2);
    const { receivables, payables } = await alice.bookkeeping.partyStatement({ ...acme, partyId: elena });
    expect(receivables.openItems).toMatchObject([{ description: "Patente, seconda rata 2026", openCents: 25_000 }]);
    expect(payables.openItems).toMatchObject([{ controlAccountCode: "2010", openCents: 8000 }]);
    const teo = await alice.bookkeeping.partyStatement({ ...acme, partyId: draft.rows[2]?.partyId ?? "" });
    expect(teo.receivables).toMatchObject({ openItems: [], unallocatedCreditCents: 5000 });
    // The dashboard says what the lists it opens add up to: Teo's advance does not lower what the others owe.
    const listed = async (side: "receivable" | "payable") =>
      (await alice.directory.listParties({ ...acme, balance: side })).reduce(
        (total, { balances: { receivableDueCents, payableDueCents } }) =>
          total + (side === "receivable" ? receivableDueCents : payableDueCents),
        0,
      );
    expect(await alice.bookkeeping.overview(acme)).toMatchObject({ receivablesCents: 147_000, payablesCents: 55_000 });
    expect([await listed("receivable"), await listed("payable")]).toEqual([147_000, 55_000]);

    // The copy sent by mistake cannot be approved, nor the list sent again.
    await expect(alice.bookkeeping.approveDraft({ ...acme, id: second.operationId ?? "" })).rejects.toMatchObject({
      status: 409,
    });
    await expect(send(true)).rejects.toMatchObject({ status: 409 });
    // Cancelled, it can go in again, corrected.
    await alice.bookkeeping.voidOperation({ ...acme, id: draft.operationId ?? "", reason: "Importo sbagliato" });
    expect(await send(true)).toMatchObject({ status: "ready" });
  });

  test("only officers, and keys made for it", async () => {
    const attempt = (client: AppRouterClient) =>
      client.memberships.importBalances({ ...acme, dryRun: true, date, balances });
    await expect(attempt(site)).rejects.toMatchObject({ status: 403 });
    for (const email of ["ivo@example.com", "marco@example.com"]) {
      await expect(attempt(await signIn(email))).rejects.toMatchObject({ status: 403 });
    }
  });
});
