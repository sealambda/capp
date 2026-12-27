import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { acme, createActors, key, openItems, signIn } from "./ledger.ts";

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivoClient: AppRouterClient;
let bob: AppRouterClient;
let actors: ReturnType<typeof createActors>;
const globex = { orgSlug: "globex" } as const;
const forbidden = { code: "FORBIDDEN", status: 403 };
const notFound = { code: "NOT_FOUND", status: 404 };

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivoClient = await signIn("ivo@example.com");
  bob = await signIn("bob@example.com");
  actors = createActors(alice);
});

describe("course templates and instances", () => {
  test("the variant's linked price is the one charged, whoever records it", async () => {
    const dora = await actors.member("Dora Torna");
    // No tag of a course on it: the link is enough.
    await alice.bookkeeping.createPrice({
      ...acme,
      defaultAccountCode: "4030",
      tags: ["domenica"],
      code: "DOMENICA-2026",
      name: "Corso della domenica",
      grossAmountCents: 12_000,
      validFrom: "2026-01-01",
    });
    const template = await sara.courses.saveTemplate({
      ...acme,
      code: "DOMENICA",
      name: "Lezioni della domenica",
      defaultPriceCode: "VELA-BASE-2026",
      defaultAccountCode: "4030",
      variants: [{ code: "sun", name: "Domenica", priceCode: "DOMENICA-2026" }],
    });
    const { course, participants } = await sara.courses.instantiateCourse({
      ...acme,
      templateId: template.id,
      code: "DOMENICA-1",
      name: "Lezioni della domenica 2026",
      startDate: "2026-07-04",
      participants: [{ partyId: dora, variant: "sun" }],
    });
    await sara.courses.chargeParticipant({ ...acme, id: course.id, enrollmentId: participants[0]?.id ?? "" });
    expect(await openItems(dora)).toEqual([["Lezioni della domenica 2026", 12_000, 12_000]]);

    // An instructor only drafts: the draft says the same price.
    const { operation: draft } = await ivoClient.bookkeeping.submitOperation({
      ...acme,
      recipeId: "course_enrollment",
      input: { member: dora, course: course.id, variant: "sun", date: "2026-07-04" },
      idempotencyKey: key(),
    });
    expect(draft).toMatchObject({ status: "draft", summary: { values: { chargedCents: 12_000 } } });
  });

  test("creates a template, instantiates with price override and initial participants, charges and removes", async () => {
    const anna = await actors.member("Anna Corsi");
    const bruno = await actors.member("Bruno Corsi");

    const template = await sara.courses.saveTemplate({
      ...acme,
      code: "WEEKEND-BASE",
      name: "Corso base weekend",
      defaultPriceCode: "VELA-BASE-2026",
      defaultAccountCode: "4030",
      variants: [
        { code: "sat", name: "Saturday session" },
        { code: "sun", name: "Sunday session", priceCode: "VELA-BASE-2026" },
      ],
      active: true,
    });
    expect(template.variants).toHaveLength(2);

    // Instructors cannot manage templates.
    await expect(
      ivoClient.courses.saveTemplate({
        ...acme,
        code: "NOPE",
        name: "Nope",
        defaultPriceCode: null,
        defaultAccountCode: "4030",
        active: true,
      }),
    ).rejects.toMatchObject(forbidden);

    const { course, participants } = await sara.courses.instantiateCourse({
      ...acme,
      templateId: template.id,
      code: "WB-2026-07",
      name: "Corso base weekend luglio 2026",
      startDate: "2026-07-04",
      defaultPriceCode: "VELA-BASE-2026",
      defaultPriceCents: 28_000,
      participants: [
        { partyId: anna, variant: "sat", priceCents: 28_000 },
        { partyId: bruno, variant: null, priceCents: null },
      ],
    });
    expect(course.defaultPriceCents).toBe(28_000);
    expect(course.participantCount).toBe(2);
    expect(participants).toHaveLength(2);
    expect(participants.find((p) => p.partyId === anna)).toMatchObject({
      variant: "sat",
      variantName: "Saturday session",
    });
    expect(participants.every((p) => p.sourceOperationId === null)).toBe(true);

    // Charging Anna upgrades her unbilled placeholder row instead of duplicating it.
    const charged = await alice.bookkeeping.submitOperation({
      ...acme,
      recipeId: "course_enrollment",
      idempotencyKey: key(),
      input: {
        member: anna,
        course: course.id,
        date: "2026-07-04",
        overrideAmount: 28_000,
      },
    });
    expect(charged.operation.status).toBe("posted");

    const detail = await alice.courses.getCourse({ ...acme, id: course.id });
    expect(detail.participants).toHaveLength(2);
    const annaRow = detail.participants.find((p) => p.partyId === anna);
    const brunoRow = detail.participants.find((p) => p.partyId === bruno);
    expect(annaRow?.sourceOperationId).toBe(charged.operation.id);
    expect(brunoRow?.sourceOperationId).toBeNull();

    // Removing a charged enrollment is refused; removing an unbilled one succeeds.
    await expect(
      sara.courses.removeParticipant({ ...acme, id: course.id, enrollmentId: annaRow?.id ?? "" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const afterRemove = await sara.courses.removeParticipant({
      ...acme,
      id: course.id,
      enrollmentId: brunoRow?.id ?? "",
    });
    expect(afterRemove).toHaveLength(1);

    // Cross-tenant isolation: Bob cannot see Acme's course.
    await expect(bob.courses.getCourse({ ...acme, id: course.id })).rejects.toMatchObject(forbidden);
    await expect(bob.courses.getCourse({ ...globex, id: course.id })).rejects.toMatchObject(notFound);
  });

  test("charging someone on the roster twice charges them once, at their own price or the course's", async () => {
    const member = await actors.member("Doppia Risposta");
    const discounted = await actors.member("Prezzo Suo");
    const { course, participants } = await sara.courses.instantiateCourse({
      ...acme,
      templateId: null,
      code: "CARICO",
      name: "Corso da addebitare",
      startDate: "2026-07-04",
      defaultPriceCode: "VELA-BASE-2026",
      participants: [{ partyId: member }, { partyId: discounted, priceCents: 20_000 }],
    });
    const enrollment = (partyId: string) => participants.find((row) => row.partyId === partyId)?.id ?? "";
    const charge = (client: AppRouterClient, enrollmentId: string, org: { orgSlug: string } = acme) =>
      client.courses.chargeParticipant({ ...org, id: course.id, enrollmentId });

    // Two taps at once, then a colleague who still sees the old roster.
    const first = await Promise.all([charge(sara, enrollment(member)), charge(sara, enrollment(member))]);
    const again = await charge(alice, enrollment(member));
    expect(again.participants).toEqual(first[0].participants);
    expect(again.participants.filter((row) => row.partyId === member)).toMatchObject([
      { sourceOperationId: expect.stringMatching(/^opr_/) },
    ]);
    expect(await openItems(member)).toEqual([["Corso da addebitare", 25_000, 25_000]]);

    await charge(sara, enrollment(discounted));
    expect(await openItems(discounted)).toEqual([["Corso da addebitare", 20_000, 20_000]]);

    // A cancelled charge is not brought back by a late retry.
    const operationId = again.participants.find((row) => row.partyId === member)?.sourceOperationId ?? "";
    await alice.bookkeeping.voidOperation({ ...acme, id: operationId, reason: "Errore" });
    await expect(charge(sara, enrollment(member))).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await openItems(member)).toEqual([]);

    await expect(charge(sara, "enr_nobody")).rejects.toMatchObject(notFound);
    await expect(charge(ivoClient, enrollment(member))).rejects.toMatchObject(forbidden);
    await expect(charge(bob, enrollment(member))).rejects.toMatchObject(forbidden);
    await expect(charge(bob, enrollment(member), globex)).rejects.toMatchObject(notFound);
  });

  test("a template's included outings are granted on enrolling, and seen by the staff of that club only", async () => {
    const partyId = await actors.member("Uscite Comprese");
    const template = await sara.courses.saveTemplate({
      ...acme,
      code: "TRE-USCITE",
      name: "Corso con tre uscite",
      defaultPriceCode: "VELA-BASE-2026",
      defaultAccountCode: "4030",
      includedOutings: 3,
    });
    const { course, participants } = await sara.courses.instantiateCourse({
      ...acme,
      templateId: template.id,
      code: "TRE-2026",
      name: "Corso con tre uscite 2026",
      startDate: "2026-07-04",
      participants: [{ partyId }],
    });
    // A place kept on the roster grants nothing until it is charged.
    expect(await ivoClient.courses.outingsLeft({ ...acme, partyId })).toBe(0);
    const [place] = participants;
    await sara.courses.chargeParticipant({ ...acme, id: course.id, enrollmentId: place?.id ?? "" });
    expect(await ivoClient.courses.outingsLeft({ ...acme, partyId })).toBe(3);
    expect((await sara.directory.getPartyProfile({ ...acme, id: partyId })).outingsLeft).toBe(3);

    await expect(bob.courses.outingsLeft({ ...acme, partyId })).rejects.toMatchObject(forbidden);
    expect(await bob.courses.outingsLeft({ ...globex, partyId })).toBe(0);
  });

  test("a course takes people of its own club only, each of them once", async () => {
    const stranger = await bob.directory.createParty({
      ...globex,
      kind: "person",
      displayName: "Estraneo Globex",
      idempotencyKey: key(),
    });
    const start = { ...acme, templateId: null, name: "Corso chiuso", startDate: "2026-07-04", defaultPriceCode: null };
    const withStranger = { ...start, code: "CHIUSO-X", participants: [{ partyId: stranger.id }] };
    await expect(sara.courses.instantiateCourse(withStranger)).rejects.toMatchObject(notFound);
    expect((await sara.courses.listCourses(acme)).some((course) => course.code === "CHIUSO-X")).toBe(false);

    const { course } = await sara.courses.instantiateCourse({ ...start, code: "CHIUSO", participants: [] });
    for (const partyId of [stranger.id, "pty_nobody"]) {
      await expect(sara.courses.addParticipant({ ...acme, id: course.id, partyId })).rejects.toMatchObject(notFound);
    }
    const partyId = await actors.person("Doppio Tocco");
    const twice = await Promise.allSettled(
      [sara, alice].map((officer) => officer.courses.addParticipant({ ...acme, id: course.id, partyId })),
    );
    expect(twice.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
    const { participants } = await sara.courses.getCourse({ ...acme, id: course.id });
    expect(participants.map((participant) => participant.partyName)).toEqual(["Doppio Tocco"]);
  });

  test("adding a second composable card later in the same season works and directory shows both", async () => {
    const carlo = await actors.person("Carlo Tessere");
    await actors.post("membership", {
      member: carlo,
      date: "2026-02-01",
      seasonYear: 2026,
      cards: ["CLUB"],
      paidNow: false,
    });
    await actors.post("membership", {
      member: carlo,
      date: "2026-05-01",
      seasonYear: 2026,
      cards: ["FIV"],
      paidNow: false,
    });
    const list = await alice.directory.listParties({ ...acme, q: "Carlo Tessere" });
    expect(list[0]?.membership?.cardTypes?.sort()).toEqual(["CLUB", "FIV"]);
  });
});

describe("pinned booking operations preferences", () => {
  test("each user configures their own pinned operations per organization, and can reset to defaults", async () => {
    expect((await alice.bookkeeping.listRecipes(acme)).pinnedRecipes).toBeNull();
    expect((await sara.bookkeeping.listRecipes(acme)).pinnedRecipes).toBeNull();

    const updated = await alice.bookkeeping.updatePinnedRecipes({
      ...acme,
      recipeIds: ["manual_entry", "outing", "outing", "non_existent"],
    });
    expect(updated.pinnedRecipes).toEqual(["manual_entry", "outing"]);
    expect((await alice.bookkeeping.listRecipes(acme)).pinnedRecipes).toEqual(["manual_entry", "outing"]);
    // Sara's pins are unaffected.
    expect((await sara.bookkeeping.listRecipes(acme)).pinnedRecipes).toBeNull();
    // Reset returns null.
    expect((await alice.bookkeeping.updatePinnedRecipes({ ...acme, recipeIds: null })).pinnedRecipes).toBeNull();
    // Cross-tenant isolation.
    await expect(bob.bookkeeping.updatePinnedRecipes({ ...acme, recipeIds: [] })).rejects.toMatchObject(forbidden);
  });
});
