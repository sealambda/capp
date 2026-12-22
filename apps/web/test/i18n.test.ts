import { env } from "cloudflare:workers";
import { appRouter } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { createAuth } from "@capp/auth";
import { m } from "@capp/i18n/messages";
import { getLocale } from "@capp/i18n/runtime";
import { paraglideMiddleware } from "@capp/i18n/server";
import { createRouterClient } from "@orpc/server";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { getRuntime } from "~/server/runtime.ts";
import { sessionCookie } from "./session.ts";

const signIn = { en: "Sign in", it: "Accedi" };
type Locale = keyof typeof signIn;

/** Runs `handle` exactly as the Worker entry (src/server.ts) runs a request with these headers. */
async function inRequest<T>(headers: Record<string, string>, handle: () => Promise<T>): Promise<T> {
  const response = await paraglideMiddleware(new Request("http://localhost:3000/", { headers }), async () =>
    Response.json(await handle()),
  );
  return response.json();
}

describe("per-request locale isolation", () => {
  test("concurrent requests never see each other's locale", async () => {
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, index) => {
        const locale: Locale = index % 2 ? "it" : "en";
        // Half of the requests ask through the cookie, half through Accept-Language.
        const headers: Record<string, string> =
          index % 4 < 2 ? { cookie: `PARAGLIDE_LOCALE=${locale}` } : { "accept-language": `${locale}-XX,fr;q=0.5` };
        return inRequest(headers, async () => {
          const before = m.sign_in();
          // Yield to the other requests the way a real one does: real D1 I/O, then a timer of a
          // different length per request so they finish out of order.
          await env.DB.prepare("select 1").run();
          await new Promise((resolve) => setTimeout(resolve, (index * 7) % 25));
          return { locale, before, after: m.sign_in(), current: getLocale() };
        });
      }),
    );
    for (const { locale, ...seen } of results) {
      expect(seen).toEqual({ before: signIn[locale], after: signIn[locale], current: locale });
    }
  });

  test("the cookie wins over Accept-Language, and an unsupported locale falls back to English", async () => {
    const current = () => Promise.resolve(getLocale());
    expect(await inRequest({ cookie: "PARAGLIDE_LOCALE=it", "accept-language": "en" }, current)).toBe("it");
    expect(await inRequest({ cookie: "PARAGLIDE_LOCALE=fr", "accept-language": "de" }, current)).toBe("en");
    expect(m.sign_in()).toBe("Sign in");
  });
});

describe("user.locale", () => {
  type Message = Parameters<ReturnType<typeof getRuntime>["email"]["send"]>[0];
  const sent: Message[] = [];
  const background: Promise<unknown>[] = [];
  // The real composition root with a recording EmailPort, so tests can read what would be sent.
  const auth = () =>
    createAuth({
      ...getRuntime(),
      email: {
        send: async (message) => {
          sent.push(message);
          return {};
        },
      },
      waitUntil: (promise) => void background.push(promise),
    });
  /** Emails go out in the background (`waitUntil`): wait for them before looking. */
  async function lastEmail(to: string) {
    await Promise.all(background);
    return sent.findLast((message) => message.to === to);
  }
  const giulia = { name: "Giulia", email: "giulia@example.com", password: "giulia-password-123" };

  beforeAll(async () => {
    await seed(createDb(env.DB));
    // Signing up from an Italian page: the request carries the Paraglide cookie.
    await inRequest({ cookie: "PARAGLIDE_LOCALE=it" }, () => auth().api.signUpEmail({ body: giulia }));
  });

  test("a new account starts in the language of its sign-up request, and so does its first email", async () => {
    const { user } = await auth().api.signInEmail({ body: giulia });
    expect(user).toMatchObject({ email: giulia.email, locale: "it" });
    expect((await lastEmail(giulia.email))?.subject).toBe("Verifica la tua email per capp");
  });

  test("the sign-up payload cannot choose it", async () => {
    const body = { name: "Mallory", email: "mallory@example.com", password: "mallory-password-123", locale: "xx" };
    expect((await auth().api.signUpEmail({ body })).user).toMatchObject({ locale: "en" });
  });

  test("updateLocale persists a supported locale and rejects anything else", async () => {
    const cookie = await sessionCookie(giulia.email, giulia.password);
    const client = createRouterClient(appRouter, { context: () => createAppContext(new Headers({ cookie })) });
    const stored = () => env.DB.prepare("select locale from user where email = ?").bind(giulia.email).first("locale");

    await client.user.updateLocale({ locale: "en" });
    expect(await stored()).toBe("en");
    // @ts-expect-error — "fr" is not a supported locale; the server must refuse it too.
    await expect(client.user.updateLocale({ locale: "fr" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await client.user.updateLocale({ locale: "it" });
    expect(await stored()).toBe("it");

    const anonymous = createRouterClient(appRouter, { context: () => createAppContext(new Headers()) });
    await expect(anonymous.user.updateLocale({ locale: "it" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  test("emails use the recipient's language, not the language of the request that triggers them", async () => {
    // Giulia (it) asks for a reset from a browser whose cookie says English.
    await inRequest({ cookie: "PARAGLIDE_LOCALE=en" }, () =>
      auth().api.requestPasswordReset({ body: { email: giulia.email, redirectTo: "/auth/reset-password" } }),
    );
    expect((await lastEmail(giulia.email))?.subject).toBe("Reimposta la tua password di capp");

    // Alice (en) invites Giulia, who has an account (it), and a stranger, who gets Alice's language.
    const headers = new Headers({ cookie: await sessionCookie("alice@example.com") });
    const invite = (email: string) =>
      auth().api.createInvitation({ body: { email, role: "member", organizationId: "org_acme" }, headers });
    await invite(giulia.email);
    await invite("stranger@example.com");
    expect(await lastEmail(giulia.email)).toMatchObject({
      subject: "Unisciti a Acme su capp",
      text: expect.stringContaining("Alice ti ha invitato a unirti a Acme."),
    });
    expect((await lastEmail("stranger@example.com"))?.subject).toBe("Join Acme on capp");
  });
});
