import { type Field, ForbiddenError, RECIPES } from "@capp/core";
import { describe, expect, test } from "vitest";
import { checkMessages, loadCatalogs } from "../scripts/check-messages.ts";
import { fieldLabel, formatCents, formatDay, optionLabel, recipeTitle, summarizeOperation } from "./bookkeeping.ts";
import { invitationEmail, resetPasswordEmail, verificationEmail } from "./emails.ts";
import { translateDomainError } from "./errors.ts";
import { formatCurrency, formatDate, formatNumber, formatRelativeTime } from "./format.ts";
import { m } from "./index.ts";

const it = { locale: "it" } as const;

describe("messages", () => {
  test("fall back to the base locale outside a request", () => {
    expect(m.sign_in()).toBe("Sign in");
  });

  test("interpolate inputs per locale", () => {
    expect(m.onboarding_description({ name: "Ada" })).toBe(
      "Welcome, Ada. Books, people and members live inside an organization.",
    );
    expect(m.crs_instance_created({ name: "Vela" }, it)).toBe("Corso Vela creato");
  });
});

describe("format", () => {
  const date = new Date("2026-03-05T12:00:00Z");

  test("dates, numbers, currency and relative time follow the locale", () => {
    expect(formatDate(date, { dateStyle: "medium", timeZone: "UTC" }, "en")).toBe("Mar 5, 2026");
    expect(formatDate(date, { dateStyle: "medium", timeZone: "UTC" }, "it")).toBe("5 mar 2026");
    expect(formatNumber(1234567.5, undefined, "en")).toBe("1,234,567.5");
    expect(formatNumber(1234567.5, undefined, "it")).toBe("1.234.567,5");
    expect(formatCurrency(9.5, "EUR", "en")).toBe("€9.50");
    expect(formatCurrency(9.5, "EUR", "it")).toBe("9,50\u00a0€");
    expect(formatRelativeTime(-1, "day", "en")).toBe("yesterday");
    expect(formatRelativeTime(-1, "day", "it")).toBe("ieri");
  });

  test("defaults to the current locale", () => {
    expect(formatNumber(1234.5)).toBe("1,234.5");
  });
});

describe("translateDomainError", () => {
  test("maps domain, wire and auth codes, never the server's own message", () => {
    expect(translateDomainError(new ForbiddenError('Role "member" cannot organization:update'))).toBe(
      "You don’t have permission to do that",
    );
    expect(translateDomainError({ code: "NOT_FOUND", message: "Party not found" }, it)).toBe(
      "Non esiste più. Potrebbe essere stato eliminato.",
    );
    expect(translateDomainError({ code: "INVALID_EMAIL_OR_PASSWORD" }, it)).toBe("Email o password non corretti");
  });

  test("unknown codes use the fallback, then a generic message", () => {
    expect(translateDomainError({ code: "SOMETHING_NEW" }, { fallback: "Could not sign in" })).toBe(
      "Could not sign in",
    );
    expect(translateDomainError({ code: "constructor" }, it)).toBe("Qualcosa è andato storto. Riprova.");
    expect(translateDomainError(new Error("boom"))).toBe("Something went wrong. Try again.");
  });
});

describe("bookkeeping", () => {
  const outing = {
    recipeId: "outing",
    values: {
      date: "2026-06-10",
      boat: "Barca 1",
      instructor: "Ivo",
      participants: 3,
      chargedCents: 15000,
      receivedCents: 5000,
    },
  };

  test("an operation is summarised in one sentence, in the reader's language", () => {
    expect(summarizeOperation(outing, it)).toBe(
      "Uscita del 10 giugno 2026 con Barca 1, istruttore Ivo: 3 a bordo, 150,00\u00a0€ addebitati, 50,00\u00a0€ incassati in contanti.",
    );
    expect(summarizeOperation(outing)).toBe(
      "Outing on June 10, 2026 with Barca 1, instructor Ivo: 3 on board, €150.00 charged, €50.00 collected in cash.",
    );
    const card = { cards: "Club + FIV", seasonYear: 2026, member: "Anna", chargedCents: 2000 };
    expect(summarizeOperation({ recipeId: "membership", values: { ...card, paidNow: true } }, it)).toBe(
      "Tessera Club + FIV 2026 per Anna: 20,00\u00a0€, già incassata.",
    );
    expect(summarizeOperation({ recipeId: "membership", values: { ...card, paidNow: false } }, it)).toContain(
      "da incassare",
    );
    // Nothing offset, nothing said about it.
    const reimbursed = { instructor: "Ivo", paidCents: 20000 };
    expect(summarizeOperation({ recipeId: "instructor_payment", values: { ...reimbursed, movedCents: 0 } }, it)).toBe(
      "Rimborso a Ivo: 200,00\u00a0€ pagati.",
    );
    expect(
      summarizeOperation({ recipeId: "instructor_payment", values: { ...reimbursed, movedCents: 7500 } }, it),
    ).toContain("75,00\u00a0€ compensati");
  });

  test("money and business dates are formatted without a time zone shifting them", () => {
    expect(formatCents(123456, "it")).toBe("1.234,56\u00a0€");
    expect(formatCents(-50, "en")).toBe("-€0.50");
    expect(formatDay("2026-01-01", undefined, "it")).toBe("1 gen 2026");
  });

  test("every recipe, field and option the domain defines has a name in every language", () => {
    const names = (fields: Record<string, Field>): { fields: string[]; options: string[] } => {
      const found = { fields: Object.keys(fields), options: [] as string[] };
      for (const field of Object.values(fields)) {
        if (field.type === "enum") found.options.push(...field.options);
        if (field.type === "list") {
          const nested = names(field.fields);
          found.fields.push(...nested.fields);
          found.options.push(...nested.options);
        }
      }
      return found;
    };
    for (const recipe of RECIPES) {
      const { fields, options } = names(recipe.fields);
      expect(recipeTitle.has(recipe.recipeId), recipe.recipeId).toBe(true);
      expect(summarizeOperation({ recipeId: recipe.recipeId, values: {} }, it), recipe.recipeId).not.toBe(
        recipeTitle(recipe.recipeId, it),
      );
      for (const name of fields) expect(fieldLabel.has(name), `${recipe.recipeId}.${name}`).toBe(true);
      for (const option of options) expect(optionLabel.has(option), `${recipe.recipeId}: ${option}`).toBe(true);
    }
    // Unknown keys fall back to themselves instead of reaching into `Object.prototype`.
    expect(fieldLabel("constructor")).toBe("constructor");
  });

  test("bookkeeping errors explain themselves", () => {
    expect(translateDomainError({ code: "CASH_LIMIT_EXCEEDED" }, it)).toBe(
      "I pagamenti in contanti devono restare sotto i 1.000 €. Usa un metodo tracciabile.",
    );
    expect(translateDomainError({ code: "PERIOD_CLOSED" })).toBe(
      "That year is closed: nothing can be added or cancelled in it.",
    );
  });
});

describe("emails", () => {
  const url = "https://capp.example.com/x?a=1&b=2";

  test("are written in the recipient's locale, whatever the current one is", () => {
    expect(verificationEmail({ name: "Ada", url }, it)).toEqual({
      subject: "Verifica la tua email per capp",
      text: `Ciao Ada,\n\nVerifica indirizzo email: ${url}\n`,
      html: '<div lang="it" dir="ltr"><p>Ciao Ada,</p><p><a href="https://capp.example.com/x?a=1&#38;b=2">Verifica indirizzo email</a></p></div>',
    });
    expect(resetPasswordEmail({ name: "Ada", url }, { locale: "en" }).subject).toBe("Reset your capp password");
    expect(resetPasswordEmail({ name: "Ada", url }, it).text).toContain("Scegli una nuova password");
  });

  test("escape user-controlled names in HTML", () => {
    const email = invitationEmail({ inviterName: "<b>Eve</b>", orgName: "A&B", url }, it);
    expect(email.subject).toBe("Unisciti a A&B su capp");
    expect(email.html).toContain("&#60;b&#62;Eve&#60;/b&#62; ti ha invitato a unirti a A&#38;B.");
    expect(email.html).not.toContain("<b>");
  });

  test("keep a typed name to one line of a name's length", () => {
    const orgName = `Vela\r\nBcc: x@example.com ${"a".repeat(2000)}`;
    const { subject } = invitationEmail({ inviterName: "Eve", orgName, url }, { locale: "en" });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.length).toBeLessThan(120);
  });
});

describe("check-messages", () => {
  test("the repository's catalogs are consistent", () => {
    const { catalogs, baseLocale } = loadCatalogs();
    expect(checkMessages(catalogs, baseLocale)).toEqual([]);
  });

  test("reports missing, orphan, mismatched and empty messages", () => {
    const plural = (one: string, other: string) => [{ match: { "n=one": one, "n=other": other } }];
    const en = { $schema: "x", hi: "Hi {name}", bye: "Bye", count: plural("{count} item", "{count} items") };
    const broken = { hi: "Ciao {nome}", extra: "In più", count: plural("{count} elemento", "") };
    expect(checkMessages({ en, it: broken }, "en")).toEqual([
      'it: "hi" uses {nome} but en uses {name}',
      'it: "extra" is not in en (orphan)',
      'it: "count" is empty',
      'it: "bye" is missing',
    ]);
  });
});
