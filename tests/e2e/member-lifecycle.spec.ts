import type { BrowserContext, Page } from "@playwright/test";
import { alice, expect, hydrated, signIn, test } from "./fixtures.ts";

/** Seeded by `pnpm db:seed`: secretary (admin), instructor, and portal-only member of Acme. */
const sara = { name: "Sara", email: "sara@example.com", password: "password123" };
const ivo = { name: "Ivo", email: "ivo@example.com", password: "password123" };
const marco = { name: "Marco", email: "marco@example.com", password: "password123" };

const QUIET_MS = 10_000;
const sessions = new Map<string, Awaited<ReturnType<BrowserContext["cookies"]>>>();
let lastSignIn = 0;

test.afterAll(() => new Promise((resolve) => setTimeout(resolve, Math.max(0, lastSignIn + QUIET_MS - Date.now()))));

async function signInAs(page: Page, account: typeof sara, landing = "/org/acme/bookkeeping") {
  const context = page.context();
  await context.clearCookies();
  const cookies = sessions.get(account.email);
  if (cookies) {
    await context.addCookies(cookies);
  } else {
    for (const lastTry of [false, true]) {
      const answered = page.waitForResponse((response) => response.url().includes("/api/auth/sign-in/email"));
      await signIn(page, account);
      const response = await answered;
      if (response.status() !== 429 || lastTry) break;
      await page.waitForTimeout(Number(response.headers()["x-retry-after"] ?? 10) * 1000 + 500);
    }
    await expect(page).toHaveURL(/\/org\/acme\//);
    sessions.set(account.email, await context.cookies());
    lastSignIn = Date.now();
  }
  await page.goto(landing);
  await hydrated(page);
}

async function openStatement(page: Page, name: string) {
  await page.goto("/org/acme/directory");
  await hydrated(page);
  await page.getByLabel("Search by name").fill(name);
  await page.getByRole("main").getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await hydrated(page);
}

const partyOption = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`);

async function pickPerson(container: ReturnType<Page["locator"]>, label: string, name: string) {
  await container.getByRole("searchbox", { name: label }).fill(name);
  await container.getByRole("button", { name: partyOption(name) }).click();
}

const samplePdf = Buffer.from("%PDF-1.4\n% E2E test medical cert\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

test("join request, approval, combined €500 transfer, and federation card registration", async ({ page, suffix }) => {
  const firstName = "Giada";
  const lastName = `Life${suffix}`;
  const fullName = `${firstName} ${lastName}`;
  const email = `giada-${suffix}@example.com`;
  const main = page.getByRole("main");

  await test.step("prospective member submits the public join form with Club + UISP", async () => {
    await page.context().clearCookies();
    await page.goto("/join/acme");
    await hydrated(page);
    await expect(page.getByRole("heading", { name: /Join/ })).toBeVisible();
    await page.getByRole("checkbox", { name: /UISP/ }).check();
    await expect(page.getByText("€50.00").first()).toBeVisible();

    await page.getByLabel("First name").fill(firstName);
    await page.getByLabel("Last name").fill(lastName);
    // Picking a minor birth date prompts for a required parent/guardian before continuing.
    await page.getByLabel("Birth date").fill("2014-06-15");
    await expect(page.getByLabel("Parent / guardian")).toBeVisible();
    await page.getByLabel("Birth date").fill("1994-06-15");
    await page.getByLabel("Birth place").fill("Como");
    await page.getByLabel("Address").fill("Via Volta 12");
    await page.getByLabel("CAP").fill("22100");
    await page.getByLabel("City").fill("Como");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Phone", { exact: true }).fill("+39 333 1112233");

    // Attaching a medical certificate without an issue date blocks submission instead of dropping the file.
    await page.getByLabel(/PDF or photo/).setInputFiles({
      name: "giada-cert.pdf",
      mimeType: "application/pdf",
      buffer: samplePdf,
    });
    await page.getByRole("checkbox", { name: /club statute/i }).check();
    await page.getByRole("button", { name: "Submit membership request" }).click();
    await expect(page.getByText("Enter the certificate issue date to attach this file.")).toBeVisible();
    await page.getByRole("button", { name: "Remove file" }).click();

    await page.getByRole("button", { name: "Submit membership request" }).click();
    await expect(page.getByText("Request received")).toBeVisible();
    await expect(page.getByRole("heading", { name: "How to pay" })).toBeVisible();
    await expect(page.getByText(/Amount due: €50\.00/)).toBeVisible();
  });

  await test.step("secretary approves request, sees pending cards, and opens pre-filled payment form", async () => {
    await signInAs(page, sara, "/org/acme/memberships");
    await expect(main.getByText(fullName)).toBeVisible();
    await main.getByRole("button", { name: "Approve" }).first().click();
    const confirmDialog = page.getByRole("dialog");
    await expect(confirmDialog).toContainText(email);
    await confirmDialog.getByRole("button", { name: "Approve" }).click();
    await expect(main.getByText(fullName)).toHaveCount(0);

    await page.getByRole("tab", { name: "Pending payment" }).click();
    const pendingRow = main.getByRole("listitem").filter({ hasText: fullName });
    await expect(pendingRow).toContainText("Club");
    await expect(pendingRow).toContainText("UISP");

    await pendingRow.getByRole("link", { name: "Record payment" }).click();
    await hydrated(page);
    await expect(page).toHaveURL(/\/bookkeeping\/new\/member_payment\?party=/);
    await expect(main.getByText(fullName)).toBeVisible();
  });

  await test.step("€500 bank transfer activates cards, leaves €450 advance, and issues receipt", async () => {
    await page.getByLabel("Amount (€)").fill("500");
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(`Received €500.00 from ${fullName}.`)).toBeVisible();

    await page.getByRole("link", { name: "Receipt" }).click();
    const sheet = page.getByRole("article");
    await expect(sheet).toContainText("Tessera Club");
    await expect(sheet).toContainText("Tessera UISP");
    await expect(sheet).toContainText("Acconto su quote e attività");
    await expect(sheet).toContainText("450,00");

    await openStatement(page, fullName);
    await expect(main.getByText("-€450.00").first()).toBeVisible();

    await page.getByRole("tab", { name: "Cards & courses" }).click();
    await expect(main.getByText("Active").first()).toBeVisible();
    await expect(main.getByText("To register")).toBeVisible();
  });

  await test.step("secretary registers the UISP card number", async () => {
    await page.goto("/org/acme/memberships");
    await hydrated(page);
    await page.getByRole("tab", { name: "Federation cards" }).click();
    const item = main.getByRole("listitem").filter({ hasText: fullName });
    await expect(item).toBeVisible();
    await item.getByPlaceholder("Card number").fill(`UISP-E2E-${suffix}`);
    await item.getByRole("button", { name: "Save card ID" }).click();
    await expect(item).toHaveCount(0);
  });
});

test("undecided Patente enrollment, outings, €200 included-outings credit, and €500 transfer", async ({
  page,
  suffix,
}) => {
  const memberName = `Patente ${suffix}`;
  const main = page.getByRole("main");

  await test.step("secretary creates member, records paid cards, and adds unbilled to Patente roster", async () => {
    await signInAs(page, sara, "/org/acme/directory");
    await page.getByRole("button", { name: "Add someone" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("First name").fill("Patente");
    await dialog.getByLabel("Last name").fill(suffix);
    await dialog.getByRole("button", { name: "Add someone" }).click();
    await expect(page.getByRole("heading", { name: memberName })).toBeVisible();

    await page.getByRole("link", { name: "Membership card" }).click();
    await hydrated(page);
    await page.getByRole("button", { name: /Club.*€20\.00/ }).click();
    await page.getByRole("button", { name: /UISP.*€30\.00/ }).click();
    await page.getByRole("checkbox", { name: "Paid now" }).check();
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(page).toHaveURL(/\/bookkeeping\/operations\//);

    // €450 initial Patente advance.
    await openStatement(page, memberName);
    await page.getByRole("link", { name: "Payment received" }).click();
    await hydrated(page);
    await page.getByLabel("Amount (€)").fill("450");
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(`Received €450.00 from ${memberName}.`)).toBeVisible();

    // Add unbilled to Patente roster (undecided entro vs oltre).
    await page.goto("/org/acme/courses");
    await hydrated(page);
    const courseItem = main.getByRole("listitem").filter({ hasText: "Patente nautica ottobre 2026" });
    await courseItem.getByRole("button", { name: "Roster & details" }).click();
    const rosterDialog = page.getByRole("dialog");
    await rosterDialog.getByRole("button", { name: "Add participant" }).click();
    await pickPerson(rosterDialog, "Member", memberName);
    await rosterDialog.getByRole("button", { name: "Add participant" }).click();
    await expect(
      rosterDialog.getByRole("listitem").filter({ hasText: memberName }).getByText("Not charged"),
    ).toBeVisible();
  });

  await test.step("instructor logs a 3-student outing (€50) and a 1-student outing (€150)", async () => {
    await signInAs(page, ivo, "/org/acme/bookkeeping/new/outing");
    await page.getByRole("button", { name: "Barca 1" }).click();
    await page.getByRole("button", { name: /uscita scuola.*€40\.00/ }).click();
    const extra1 = `MateA ${suffix}`;
    const extra2 = `MateB ${suffix}`;
    for (const [idx, name] of [memberName, extra1, extra2].entries()) {
      await page.getByRole("button", { name: "Add a person" }).click();
      const row = page.getByRole("group", { name: `On board ${idx + 1}` });
      await row.getByLabel("Person").fill(name);
      if (idx === 0) await row.getByRole("button", { name: partyOption(name) }).click();
      else await row.getByRole("button", { name: `Add “${name}”` }).click();
    }
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(/3 on board, €150\.00 charged/)).toBeVisible();

    await page.goto("/org/acme/bookkeeping/new/outing");
    await hydrated(page);
    await page.getByRole("button", { name: "Barca 2" }).click();
    await page.getByRole("button", { name: /uscita scuola.*€40\.00/ }).click();
    await page.getByRole("button", { name: "Add a person" }).click();
    const solo = page.getByRole("group", { name: "On board 1" });
    await solo.getByLabel("Person").fill(memberName);
    await solo.getByRole("button", { name: partyOption(memberName) }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(/1 on board, €150\.00 charged/)).toBeVisible();
  });

  await test.step("owner enrolls in Patente Oltre (€1,350) with €200 included outings credit, applies credit, and records €500 transfer", async () => {
    await signInAs(page, alice, "/org/acme/bookkeeping/new/course_enrollment");
    await pickPerson(main, "Member", memberName);
    await page.getByRole("button", { name: /Patente nautica ottobre 2026/ }).click();
    await page.getByLabel("Licence track").selectOption("oltre_motore_vela");
    await page.getByLabel("Included outings credit (€)").fill("200");
    await page.getByRole("button", { name: "Record" }).click();
    await expect(page).toHaveURL(/\/bookkeeping\/operations\//);
    await expect(main.getByText(/enrolled in Patente nautica ottobre 2026: €1,350\.00/)).toBeVisible();

    // Apply all available credit (€450 + €200 = €650) against €1,550 open charges -> €900 remaining.
    await openStatement(page, memberName);
    await expect(main.getByText("Credit not yet used: €650.00")).toBeVisible();
    await page.getByRole("button", { name: "Use the credit" }).click();
    await expect(page.getByText("Credit applied")).toBeVisible();
    await expect(main.getByText("€900.00").first()).toBeVisible();

    // Second €500 bank transfer -> €400 remaining.
    await page.getByRole("link", { name: "Payment received" }).click();
    await hydrated(page);
    await page.getByLabel("Amount (€)").fill("500");
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await openStatement(page, memberName);
    await expect(main.getByText("€400.00").first()).toBeVisible();
  });
});

test("someone added to a course roster is charged from it later, once, at the price agreed with them", async ({
  page,
  suffix,
}) => {
  const name = `Roster ${suffix}`;
  await signInAs(page, sara, "/org/acme/courses");
  const course = page.getByRole("main").getByRole("listitem").filter({ hasText: "Patente nautica ottobre 2026" });
  await course.getByRole("button", { name: "Roster & details" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add participant" }).click();
  await dialog.getByRole("searchbox", { name: "Member" }).fill(name);
  await dialog.getByRole("button", { name: `Add “${name}”` }).click();
  await dialog.getByLabel("Special price").fill("300");
  await dialog.getByRole("button", { name: "Add participant" }).click();

  const line = dialog.getByRole("listitem").filter({ hasText: name });
  await expect(line.getByText("Not charged")).toBeVisible();
  await line.getByRole("button", { name: "Charge" }).click();
  await expect(line.getByRole("link", { name: "Charged" })).toBeVisible();
  await expect(line.getByRole("button", { name: "Charge" })).toHaveCount(0);

  await openStatement(page, name);
  await expect(page.getByRole("main").getByText("€300.00").first()).toBeVisible();
});

test("member portal: medical cert upload, officer approval, self-service renewal and cancellation", async ({
  page,
  suffix,
}) => {
  const certFile = `marco-e2e-${suffix}.pdf`;
  // Issued a month ago, so it is valid whatever day this runs; it lasts a year less a day.
  const issued = new Date();
  issued.setUTCDate(issued.getUTCDate() - 30);
  const expires = new Date(Date.UTC(issued.getUTCFullYear() + 1, issued.getUTCMonth(), issued.getUTCDate() - 1));
  const expiresOn = expires.toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" });
  // The furthest season the club sells.
  const season = String(new Date().getFullYear() + 1);
  const main = page.getByRole("main");

  await test.step("Marco uploads a medical certificate from his portal", async () => {
    await signInAs(page, marco, "/org/acme/me");
    await main.getByRole("link", { name: /^Medical cert/ }).click();
    await page.getByLabel("Issue date").fill(issued.toISOString().slice(0, 10));
    await page.getByLabel(/PDF or photo/).setInputFiles({
      name: certFile,
      mimeType: "application/pdf",
      buffer: samplePdf,
    });
    await page.getByRole("button", { name: "Upload medical certificate" }).click();
    await expect(main.getByText(certFile)).toBeVisible();
    await expect(main.getByText("Pending review").first()).toBeVisible();
  });

  await test.step("secretary previews and approves Marco's medical certificate", async () => {
    await signInAs(page, sara, "/org/acme/memberships");
    await page.getByRole("tab", { name: "Medical certs" }).click();
    const certCard = main.locator("div").filter({ hasText: certFile }).filter({ hasText: "Approve" }).last();
    await expect(certCard).toBeVisible();
    await certCard.getByRole("button", { name: "Preview" }).click();
    const previewDialog = page.getByRole("dialog");
    await expect(previewDialog).toContainText(certFile);
    await previewDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(previewDialog).toHaveCount(0);

    await certCard.getByRole("button", { name: "Approve" }).click();
    await expect(main.getByText(certFile)).toHaveCount(0);
  });

  await test.step("Marco sees the valid cert, renews for next season, then cancels the unpaid renewal", async () => {
    await signInAs(page, marco, "/org/acme/me");
    await expect(main.getByText("Valid", { exact: true })).toBeVisible();
    await expect(main.getByText(expiresOn).first()).toBeVisible();

    await page.getByRole("button", { name: "Renew or add card" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Season year").fill(season);
    await expect(dialog.getByRole("checkbox", { name: /Club/ })).toBeChecked();
    await dialog.getByRole("checkbox", { name: /UISP/ }).check();
    await dialog.getByRole("button", { name: "Confirm renewal" }).click();
    await expect(dialog).toHaveCount(0);

    // Renewal lands directly on Payments with persistent payment instructions.
    await expect(main.getByRole("heading", { name: "How to pay" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Cancel unpaid renewal" })).toHaveCount(1);
    await expect(main.getByText(/Cancels all 2 cards in this renewal together/)).toBeVisible();
    // Cancelling requires confirmation before voiding the shared membership operation.
    await main.getByRole("button", { name: "Cancel unpaid renewal" }).click();
    const cancelDialog = page.getByRole("dialog");
    await cancelDialog.getByRole("button", { name: "Yes, cancel renewal" }).click();
    await expect(main.getByRole("button", { name: "Cancel unpaid renewal" })).toHaveCount(0);
  });
});

test("member becomes instructor, rents at €75 discount, and settles both ways", async ({ page, suffix }) => {
  const chiara = `Chiara ${suffix}`;
  const main = page.getByRole("main");

  await test.step("secretary creates member, records paid card, and adds Instructor role", async () => {
    await signInAs(page, sara, "/org/acme/directory");
    await page.getByRole("button", { name: "Add someone" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("First name").fill("Chiara");
    await dialog.getByLabel("Last name").fill(suffix);
    await dialog.getByRole("button", { name: "Add someone" }).click();
    await expect(page.getByRole("heading", { name: chiara })).toBeVisible();

    await page.getByRole("link", { name: "Membership card" }).click();
    await hydrated(page);
    await page.getByRole("button", { name: /Club.*€20\.00/ }).click();
    await page.getByRole("button", { name: /UISP.*€30\.00/ }).click();
    await page.getByRole("checkbox", { name: "Paid now" }).check();
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(page).toHaveURL(/\/bookkeeping\/operations\//);

    await openStatement(page, chiara);
    await page.getByRole("tab", { name: "Details" }).click();
    await hydrated(page);
    await page.getByRole("button", { name: "Instructor" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Saved")).toBeVisible();
  });

  await test.step("discounted €75 rental and 2 cruise outings (€120): club pays net €45", async () => {
    await signInAs(page, alice, "/org/acme/bookkeeping/new/boat_rental");
    await pickPerson(main, "Person", chiara);
    await page.getByRole("button", { name: "Barca 4" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(/€75\.00/)).toBeVisible();

    for (const boat of ["Barca 4", "Barca 5"]) {
      await page.goto("/org/acme/bookkeeping/new/outing");
      await hydrated(page);
      await page.getByRole("button", { name: boat }).click();
      await pickPerson(main, "Instructor", chiara);
      await page.getByRole("button", { name: /uscita in crociera.*€60\.00/ }).click();
      await page.getByRole("button", { name: "Record" }).click();
      await expect(page).toHaveURL(/\/bookkeeping\/operations\//);
    }

    await openStatement(page, chiara);
    await page.getByRole("link", { name: "Pay an instructor" }).click();
    await hydrated(page);
    await page.getByRole("group", { name: "Deduct what they owe" }).getByRole("checkbox").check();
    await expect(page.getByText("Netted: €75.00")).toBeVisible();
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(/€45\.00 paid, €75\.00 offset/)).toBeVisible();
  });

  await test.step("2 rentals (€150) vs 1 school outing (€40): single settlement nets €40 and collects €110", async () => {
    for (const boat of ["Barca 4", "Barca 5"]) {
      await page.goto("/org/acme/bookkeeping/new/boat_rental");
      await hydrated(page);
      await pickPerson(main, "Person", chiara);
      await page.getByRole("button", { name: boat }).click();
      await page.getByRole("button", { name: "Record" }).click();
      await expect(main.getByText(/€75\.00/)).toBeVisible();
    }

    await page.goto("/org/acme/bookkeeping/new/outing");
    await hydrated(page);
    await page.getByRole("button", { name: "Barca 1" }).click();
    await pickPerson(main, "Instructor", chiara);
    await page.getByRole("button", { name: /uscita scuola.*€40\.00/ }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(page).toHaveURL(/\/bookkeeping\/operations\//);

    // Single two-way settlement: nets €40 and collects remaining €110 with receipt.
    await openStatement(page, chiara);
    await page.getByRole("link", { name: "Pay an instructor" }).click();
    await hydrated(page);
    const owedBoxes = page.getByRole("group", { name: "Deduct what they owe" }).getByRole("checkbox");
    await owedBoxes.nth(0).check();
    await owedBoxes.nth(1).check();
    await expect(page.getByText("Netted: €40.00")).toBeVisible();
    await expect(page.getByText("To collect: €110.00")).toBeVisible();
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(
      main.getByText(`Settlement with ${chiara}: €110.00 collected, €40.00 offset against reimbursements.`),
    ).toBeVisible();
    await openStatement(page, chiara);
    await expect(main.getByText("€0.00").first()).toBeVisible();
  });
});

test("a parent opens the personal area of the child the secretary shared with them", async ({ page, suffix }) => {
  const child = `Nina ${suffix}`;
  const phone = `+39 333 ${suffix}`;
  const main = page.getByRole("main");
  const person = (name: string | RegExp) => page.getByRole("group", { name: "Person" }).getByRole("button", { name });

  await test.step("secretary adds the child and gives Marco access", async () => {
    await signInAs(page, sara, "/org/acme/directory");
    await page.getByRole("button", { name: "Add someone" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("First name").fill("Nina");
    await dialog.getByLabel("Last name").fill(suffix);
    await dialog.getByRole("button", { name: "Add someone" }).click();
    await expect(page.getByRole("heading", { name: child })).toBeVisible();

    await page.getByRole("tab", { name: "Dashboard access" }).click();
    await page.getByLabel("Their email").fill(marco.email);
    await page.getByRole("button", { name: "Give access" }).click();
    await expect(page.getByRole("button", { name: "Remove access for Marco" })).toBeVisible();
  });

  await test.step("Marco starts on his own area, and opens the child's from any page of it", async () => {
    await signInAs(page, marco, "/org/acme/me");
    await expect(person(/^Marco/)).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("tab", { name: "Profile" }).click();
    await person(child).click();
    await expect(page).toHaveURL(/\/me\/profile\?person=/);
    await expect(main.getByText("Sign-in email")).toHaveCount(0);
    await main.getByRole("button", { name: "Add phone" }).click();
    await main
      .getByRole("textbox", { name: /Phone numbers/ })
      .last()
      .fill(phone);
    await main.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Saved")).toBeVisible();

    // The person stays the same from page to page.
    await page.getByRole("tab", { name: "Home" }).click();
    await expect(page.getByRole("heading", { name: child })).toBeVisible();
  });

  await test.step("what he saved for the child is not on his own profile", async () => {
    await page.getByRole("tab", { name: "Profile" }).click();
    await expect(main.locator(`input[value="${phone}"]`)).toHaveCount(1);
    await person(/^Marco/).click();
    await expect(main.getByText("Sign-in email")).toBeVisible();
    await expect(main.locator(`input[value="${phone}"]`)).toHaveCount(0);
  });
});
