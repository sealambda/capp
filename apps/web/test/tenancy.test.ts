import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { createRouterClient } from "@orpc/server";
import { beforeAll, expect, test } from "vitest";
import { safeRedirect } from "~/lib/safe-redirect.ts";
import { createAppContext } from "~/server/context.ts";
import { acme, signIn } from "./ledger.ts";

// What every org-scoped procedure inherits from `orgProcedure`. What a tenant's own rows and
// roles allow is in the bookkeeping suites.

const anonymous = createRouterClient(appRouter, { context: () => createAppContext(new Headers()) });
let alice: AppRouterClient;

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
});

test("requires a session", async () => {
  await expect(anonymous.me()).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
  await expect(anonymous.bookkeeping.getPickers(acme)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});

test("resolves the session into the user and their organizations", async () => {
  expect(await alice.me()).toEqual({
    user: { id: "usr_alice", name: "Alice", email: "alice@example.com" },
    organizations: [
      {
        id: "org_acme",
        name: "Acme",
        slug: "acme",
        role: "owner",
        people: [],
        modules: { jurisdiction: "it-asd", activities: ["sailing", "courses"], capabilities: ["fleet", "courses"] },
      },
    ],
  });
});

test("another organization is 403, an unknown one 404", async () => {
  await expect(alice.bookkeeping.getPickers({ orgSlug: "globex" })).rejects.toMatchObject({
    code: "FORBIDDEN",
    status: 403,
  });
  await expect(alice.bookkeeping.getPickers({ orgSlug: "does-not-exist" })).rejects.toMatchObject({
    code: "NOT_FOUND",
    status: 404,
  });
});

test("sign-in returns to a path on this site only", () => {
  const origin = "https://capp.example.com";
  expect(safeRedirect("/org/acme/bookkeeping?tab=drafts#top", origin)).toBe("/org/acme/bookkeeping?tab=drafts#top");
  expect(safeRedirect(`${origin}/org/acme`, origin)).toBe("/org/acme");
  for (const elsewhere of [
    undefined,
    "",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "https://evil.example/",
    "javascript:alert(1)",
  ]) {
    expect(safeRedirect(elsewhere, origin), String(elsewhere)).toBe("/");
  }
});
