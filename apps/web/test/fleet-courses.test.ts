import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { beforeAll, expect, test } from "vitest";
import { acme, key, signIn } from "./ledger.ts";

// The fleet and the courses: two short lists the officers keep, which the forms and the books read.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivo: AppRouterClient;
/** Bob owns Globex and has no place in Acme. */
let bob: AppRouterClient;
const globex = { orgSlug: "globex" } as const;
const forbidden = { code: "FORBIDDEN", status: 403 };

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivo = await signIn("ivo@example.com");
  bob = await signIn("bob@example.com");
});

test("officers keep the fleet: a boat is ours or chartered, its tags are free, its code is unique", async () => {
  const boat = await sara.fleet.saveBoat({
    ...acme,
    code: "B9",
    name: "Barca 9",
    chartered: true,
    tags: ["Crociera", " crociera", "Bavaria 40"],
  });
  expect(boat).toMatchObject({ chartered: true, tags: ["crociera", "bavaria 40"], active: true });
  expect(await sara.fleet.saveBoat({ ...acme, ...boat, name: "Barca Nove", active: false })).toMatchObject({
    id: boat.id,
    name: "Barca Nove",
    chartered: true,
    active: false,
  });
  await expect(sara.fleet.saveBoat({ ...acme, code: "B1", name: "Doppia" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(ivo.fleet.saveBoat({ ...acme, code: "B8", name: "Barca 8" })).rejects.toMatchObject(forbidden);

  // Everyone reads the fleet, retired boats included; the forms offer only those in use.
  expect((await ivo.fleet.listBoats(acme)).find((row) => row.id === boat.id)).toMatchObject({ active: false });
  expect((await ivo.bookkeeping.getPickers(acme)).boats.map((row) => row.id)).not.toContain(boat.id);
});

test("two boats under one name: an agent that is given the name must ask which", async () => {
  for (const code of ["G1", "G2"]) await sara.fleet.saveBoat({ ...acme, code, name: "Gemella" });
  const asked = await alice.agent.callTool({
    ...acme,
    name: "log_sailing_outing",
    arguments: { boat: "Gemella" },
    idempotencyKey: key(),
  });
  expect(asked).toMatchObject({
    status: "needs_disambiguation",
    unresolved: [{ field: "boat", query: "Gemella", candidates: [{ code: "G1" }, { code: "G2" }] }],
  });
});

test("officers keep the courses: a past course leaves the forms and stays listed", async () => {
  const course = await alice.courses.saveCourse({
    ...acme,
    code: "VELA-SPI",
    name: "Corso spinnaker",
    startDate: "2026-09-01",
  });
  await expect(sara.courses.saveCourse({ ...acme, code: "VELA-SPI", name: "Doppio" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(ivo.courses.saveCourse({ ...acme, code: "X", name: "X" })).rejects.toMatchObject(forbidden);
  await alice.courses.saveCourse({ ...acme, ...course, active: false });

  expect((await ivo.courses.listCourses(acme)).find((row) => row.id === course.id)).toMatchObject({
    startDate: "2026-09-01",
    active: false,
  });
  expect((await ivo.bookkeeping.getPickers(acme)).courses.map((row) => row.id)).not.toContain(course.id);
});

test("another organization's boats and courses do not exist for you", async () => {
  await expect(alice.fleet.listBoats(globex)).rejects.toMatchObject(forbidden);
  await expect(alice.courses.listCourses(globex)).rejects.toMatchObject(forbidden);

  const [boat] = await alice.fleet.listBoats(acme);
  const [course] = await alice.courses.listCourses(acme);
  await expect(bob.fleet.saveBoat({ ...globex, id: boat?.id, code: "X", name: "X" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(bob.courses.saveCourse({ ...globex, id: course?.id, code: "X", name: "X" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect((await alice.fleet.listBoats(acme))[0]).toEqual(boat);
  expect((await alice.courses.listCourses(acme))[0]).toEqual(course);
});
