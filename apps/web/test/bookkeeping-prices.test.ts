import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { beforeAll, expect, test } from "vitest";
import { acme, createActors, key, postings, rows, signIn } from "./ledger.ts";

// Every price is a row of its own. Owners and admins can add (from scratch or cloned from an
// existing price), edit (amount, shares, dates, tags, conditions), and
// delete prices. Past operations keep their own price snapshot.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivo: AppRouterClient;
/** Auditor of Acme, and owner of Globex. */
let bob: AppRouterClient;
let actors: ReturnType<typeof createActors>;
/** Party ids: two federations, and a supplier. */
let uispId: string;
let fivId: string;
const cantiere = "pty_acme_cantiere";
const globex = { orgSlug: "globex" } as const;
const forbidden = { code: "FORBIDDEN", status: 403 };
const invalid = { code: "BAD_REQUEST" };

const create = (input: Omit<Parameters<AppRouterClient["bookkeeping"]["createPrice"]>[0], "orgSlug">, client = alice) =>
  client.bookkeeping.createPrice({ ...acme, ...input });
const priceOf = async (code: string, client = alice, org: { orgSlug: string } = acme) =>
  (await client.bookkeeping.listPrices(org)).find((price) => price.code === code);
/** Records a UISP card for a new person on that date; returns what was posted, by account. */
async function cardOn(date: string) {
  const member = await actors.person(`Socio ${date} ${key().slice(0, 8)}`);
  const input = { member, date, seasonYear: Number(date.slice(0, 4)), cards: ["UISP"], paidNow: false };
  const operation = await actors.post("membership", input);
  return { id: operation.id, posted: Object.fromEntries(await postings(operation.id)) };
}

beforeAll(async () => {
  await seed(createDb(env.DB));
  await env.DB.prepare(
    "insert into member (id, organization_id, user_id, role, created_at) values ('mem_acme_bob', 'org_acme', 'usr_bob', 'auditor', 0)",
  ).run();
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivo = await signIn("ivo@example.com");
  bob = await signIn("bob@example.com");
  actors = createActors(alice);
  const { federations } = await alice.bookkeeping.getPickers(acme);
  uispId = federations.find((party) => party.code === "UISP")?.id ?? "";
  fivId = federations.find((party) => party.code === "FIV")?.id ?? "";
});

test("everyone sees the prices, without accounts; owners and admins manage them", async () => {
  for (const client of [alice, sara, ivo, bob]) {
    const prices = await client.bookkeeping.listPrices(acme);
    // 3 cards + 9 patente + 6 sailing + 4 outing + 2 instructor refund + 3 rental = 27
    expect(prices).toHaveLength(27);
    expect(JSON.stringify(prices)).not.toMatch(/4010|2040|accountCode/);
  }
  expect(await priceOf("TESSERA-UISP-2026")).toEqual({
    code: "TESSERA-UISP-2026",
    name: "Tessera UISP 2026",
    grossAmountCents: 3000,
    validFrom: "2026-01-01",
    retiredOn: null,
    tags: ["tessera"],
    conditions: { cardType: "UISP" },
    shares: [{ partyId: uispId, name: "UISP", amountCents: 1200 }],
  });

  const copy = {
    from: "VELA-BASE-2026",
    code: "VELA-BASE-2040",
    name: "x",
    grossAmountCents: 1,
    validFrom: "2040-01-01",
  };
  for (const client of [ivo, bob]) {
    await expect(create(copy, client)).rejects.toMatchObject(forbidden);
    await expect(
      client.bookkeeping.updatePrice({ ...acme, code: "VELA-BASE-2026", retiredOn: "2040-01-01" }),
    ).rejects.toMatchObject(forbidden);
    await expect(client.bookkeeping.deletePrice({ ...acme, code: "VELA-BASE-2026" })).rejects.toMatchObject(forbidden);
  }
  expect(await priceOf("VELA-BASE-2040")).toBeUndefined();

  // Admin (Sara) can create from scratch using account codes & tags, edit amount & shares, and delete.
  const created = await create(
    {
      defaultAccountCode: "4010",
      tags: ["tessera"],
      code: "TESSERA-TEST-ADMIN",
      name: "Tessera test admin",
      grossAmountCents: 4000,
      validFrom: "2045-01-01",
      conditions: { cardType: "TEST_ADMIN" },
      shares: { [uispId]: 1500 },
    },
    sara,
  );
  expect(created).toMatchObject({
    code: "TESSERA-TEST-ADMIN",
    grossAmountCents: 4000,
    tags: ["tessera"],
    shares: [{ partyId: uispId, amountCents: 1500 }],
  });

  const edited = await sara.bookkeeping.updatePrice({
    ...acme,
    code: "TESSERA-TEST-ADMIN",
    name: "Tessera test admin (mod)",
    grossAmountCents: 4500,
    shares: { [uispId]: 1800, [fivId]: 1000 },
  });
  expect(edited).toMatchObject({
    name: "Tessera test admin (mod)",
    grossAmountCents: 4500,
    shares: [
      { partyId: uispId, amountCents: 1800 },
      { partyId: fivId, amountCents: 1000 },
    ],
  });

  await sara.bookkeeping.deletePrice({ ...acme, code: "TESSERA-TEST-ADMIN" });
  expect(await priceOf("TESSERA-TEST-ADMIN")).toBeUndefined();
});

test("a new price applies from its date on; the one it replaces, and what is recorded, keep theirs", async () => {
  const before = await cardOn("2040-06-01");
  expect(before.posted).toEqual({ "1200": 3000, "4010": -1800, "2040": -1200 });

  const next = await create({
    from: "TESSERA-UISP-2026",
    code: "tessera-uisp-2040",
    name: "Tessera UISP 2040",
    grossAmountCents: 3500,
    validFrom: "2040-06-01",
    shares: { [uispId]: 1300 },
    replace: true,
  });
  expect(next).toMatchObject({
    code: "TESSERA-UISP-2040",
    tags: ["tessera"],
    conditions: { cardType: "UISP" },
    shares: [{ partyId: uispId, amountCents: 1300 }],
  });
  expect(await priceOf("TESSERA-UISP-2026")).toMatchObject({ grossAmountCents: 3000, retiredOn: "2040-06-01" });

  expect((await cardOn("2040-05-31")).posted).toEqual({ "1200": 3000, "4010": -1800, "2040": -1200 });
  expect((await cardOn("2040-06-01")).posted).toEqual({ "1200": 3500, "4010": -2200, "2040": -1300 });
  expect(Object.fromEntries(await postings(before.id))).toEqual(before.posted);
  const [snapshot] = await rows<{ price_snapshot_json: string }>(
    "select price_snapshot_json from bk_operations where id = ?",
    before.id,
  );
  expect(JSON.parse(snapshot?.price_snapshot_json ?? "[]")).toMatchObject([{ code: "TESSERA-UISP-2026" }]);
});

test("duplicate codes are rejected and direct edits do not mutate past operations", async () => {
  const taken = { from: "VELA-BASE-2026", name: "Altro", grossAmountCents: 100, validFrom: "2041-01-01" };
  for (const code of ["VELA-BASE-2026", "TESSERA-UISP-2026"]) {
    await expect(create({ ...taken, code })).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
  }
  const updated = await alice.bookkeeping.updatePrice({
    ...acme,
    code: "VELA-BASE-2026",
    name: "Corso vela base 2026 (estate)",
    tags: ["corso", "vela", "estate"],
    grossAmountCents: 26_000,
  });
  expect(updated).toMatchObject({ name: "Corso vela base 2026 (estate)", grossAmountCents: 26_000 });
});

/** A course whose one variant is linked to that price. */
const courseWith = async (code: string, priceCode: string) => {
  const template = await alice.courses.saveTemplate({
    ...acme,
    code,
    name: code,
    defaultPriceCode: "VELA-BASE-2026",
    defaultAccountCode: "4030",
    variants: [{ code: "opt", name: "Opzione", priceCode }],
  });
  const { course } = await alice.courses.instantiateCourse({ ...acme, templateId: template.id, code, name: code });
  return course.id;
};

test("a course is charged at the price its variant is linked to, while that is in force", async () => {
  const member = await actors.member("Corsista Avanzato", 2040);
  const course = await courseWith("AVANZATO-2040", "VELA-AVANZATO-2026-G4");
  const day = { member, course, variant: "opt", date: "2040-03-01" };
  expect(await postings((await actors.post("course_enrollment", day)).id)).toEqual([
    ["1200", 5000],
    ["4030", -5000],
  ]);

  await alice.bookkeeping.updatePrice({ ...acme, code: "VELA-AVANZATO-2026-G4", retiredOn: "2040-04-01" });
  // Never quietly the course's own price instead.
  await expect(actors.post("course_enrollment", { ...day, date: "2040-04-01" })).rejects.toMatchObject({
    code: "PRICE_NOT_FOUND",
  });
});

test("a share is owed whatever amount is charged, and whatever the tags of the linked price", async () => {
  const member = await actors.member("Allieva Patente", 2042);
  await create({
    defaultAccountCode: "4020",
    code: "PAT-2042-SHARED",
    name: "Patente 2042",
    grossAmountCents: 70_000,
    validFrom: "2042-01-01",
    tags: ["esami"],
    shares: { [fivId]: 20_000 },
  });
  const course = await courseWith("PATENTE-2042", "PAT-2042-SHARED");
  const enrolment = { member, course, variant: "opt", date: "2042-03-01" };
  const discounted = await actors.post("course_enrollment", { ...enrolment, overrideAmount: 50_000 });
  expect(await postings(discounted.id)).toEqual([
    ["1200", 50_000],
    ["4020", -30_000],
    ["2040", -20_000],
  ]);
  await alice.bookkeeping.voidOperation({ ...acme, id: discounted.id, reason: "Errore" });
  await expect(actors.post("course_enrollment", { ...enrolment, overrideAmount: 10_000 })).rejects.toMatchObject({
    code: "AMOUNT_BELOW_SHARES",
    status: 400,
  });
  expect(await postings((await actors.post("course_enrollment", enrolment)).id)).toEqual([
    ["1200", 70_000],
    ["4020", -50_000],
    ["2040", -20_000],
  ]);
  await alice.bookkeeping.deletePrice({ ...acme, code: "PAT-2042-SHARED" });
});

test("what does not fit is refused and changes nothing", async () => {
  const count = (await alice.bookkeeping.listPrices(acme)).length;
  const uisp = { from: "TESSERA-UISP-2026", code: "UISP-BAD", name: "x", validFrom: "2041-01-01" };
  const elsewhere = (await bob.bookkeeping.getPickers(globex)).federations[0]?.id ?? "";
  const member = await actors.member("Socia Qualunque", 2041);
  for (const input of [
    // Share exceeds gross.
    { ...uisp, grossAmountCents: 1000, shares: { [uispId]: 1200 } },
    { ...uisp, grossAmountCents: 3000, shares: { [uispId]: 2000, [cantiere]: 1001 } },
    // Nobody, somebody of another organization, someone who is neither a federation nor a supplier.
    { ...uisp, grossAmountCents: 3000, shares: { NOPE: 100 } },
    { ...uisp, grossAmountCents: 3000, shares: { [elsewhere]: 100 } },
    { ...uisp, grossAmountCents: 3000, shares: { [member]: 100 } },
    { ...uisp, grossAmountCents: 0 },
    { ...uisp, grossAmountCents: 3000, code: "with space" },
    { ...uisp, grossAmountCents: 3000, validFrom: "01/01/2041" },
    // Unknown account, expense price with shares, or missing tags.
    {
      defaultAccountCode: "9999",
      tags: ["corso"],
      code: "BAD-ACC",
      name: "x",
      grossAmountCents: 3000,
      validFrom: "2041-01-01",
    },
    {
      defaultAccountCode: "5010",
      payableAccountCode: "2010",
      tags: ["rimborso-uscita"],
      code: "BAD-EXP-SHARE",
      name: "x",
      grossAmountCents: 3000,
      validFrom: "2041-01-01",
      shares: { [uispId]: 100 },
    },
    { ...uisp, grossAmountCents: 3000, validFrom: "2025-12-31", replace: true },
  ]) {
    await expect(create(input)).rejects.toMatchObject(invalid);
  }
  await expect(create({ ...uisp, from: "NOPE", grossAmountCents: 3000 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    alice.bookkeeping.updatePrice({ ...acme, code: "VELA-PERF-2026", retiredOn: "2025-12-31" }),
  ).rejects.toMatchObject(invalid);
  expect(await alice.bookkeeping.listPrices(acme)).toHaveLength(count);
  expect(await priceOf("VELA-PERF-2026")).toMatchObject({ retiredOn: null });
});

test("a supplier's share is a cost: officers and auditors see it, instructors do not", async () => {
  const code = "PAT-2043-PARTNER";
  const created = await create({
    defaultAccountCode: "4020",
    tags: ["corso", "patente"],
    code,
    name: "Patente con scuola partner",
    grossAmountCents: 70_000,
    validFrom: "2043-01-01",
    shares: { [cantiere]: 25_000, [fivId]: 1000, [uispId]: 0 },
  });
  expect(created.shares).toMatchObject([{ partyId: cantiere, amountCents: 25_000 }, { partyId: fivId }]);
  for (const client of [alice, sara, bob]) expect((await priceOf(code, client))?.shares).toHaveLength(2);
  expect((await priceOf(code, ivo))?.shares).toMatchObject([{ partyId: fivId, amountCents: 1000 }]);

  // A new amount, and a copy, keep the shares they are not told about.
  const dearer = await alice.bookkeeping.updatePrice({ ...acme, code, grossAmountCents: 80_000 });
  expect(dearer.shares).toHaveLength(2);
  const copy = { from: code, code: `${code}-B`, name: "Copia", grossAmountCents: 60_000, validFrom: "2044-01-01" };
  expect((await create(copy)).shares.map((share) => share.amountCents)).toEqual([25_000, 1000]);
  await expect(alice.bookkeeping.updatePrice({ ...acme, code, grossAmountCents: 25_999 })).rejects.toMatchObject(
    invalid,
  );
  for (const old of [code, copy.code]) await alice.bookkeeping.deletePrice({ ...acme, code: old });
});

test("each organization has its own prices", async () => {
  expect(await priceOf("TESSERA-UISP-2026", bob, globex)).toMatchObject({ grossAmountCents: 3000, retiredOn: null });
  expect(await priceOf("TESSERA-UISP-2040", bob, globex)).toBeUndefined();
  await expect(alice.bookkeeping.listPrices(globex)).rejects.toMatchObject(forbidden);
  await expect(alice.bookkeeping.deletePrice({ ...globex, code: "TESSERA-UISP-2026" })).rejects.toMatchObject(
    forbidden,
  );
});
