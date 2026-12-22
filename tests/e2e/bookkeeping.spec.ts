import { readFile } from "node:fs/promises";
import type { BrowserContext, Page } from "@playwright/test";
import { alice, expect, hydrated, hydrationProblems, italian, signIn, test } from "./fixtures.ts";

/** Seeded by `pnpm db:seed`: the secretary (admin) and an instructor (member) of Acme. */
const sara = { name: "Sara", email: "sara@example.com", password: "password123" };
const ivo = { name: "Ivo", email: "ivo@example.com", password: "password123" };

// Sign-in is rate-limited, as it should be: three attempts per client, counted until ten seconds
// pass without one. So each account signs in once for the whole file (switching person afterwards
// swaps the session cookies), a refusal is waited out as the server asks, and the file ends with
// the quiet period that hands the other specs a fresh allowance.
const QUIET_MS = 10_000;
const sessions = new Map<string, Awaited<ReturnType<BrowserContext["cookies"]>>>();
let lastSignIn = 0;

test.afterAll(() => new Promise((resolve) => setTimeout(resolve, Math.max(0, lastSignIn + QUIET_MS - Date.now()))));

async function openBooksAs(page: Page, account: typeof sara) {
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
  await page.goto("/org/acme/bookkeeping");
  await hydrated(page);
}

/** Finds a person in the directory and opens their balance. */
async function openStatement(page: Page, name: string) {
  await page.goto("/org/acme/directory");
  await hydrated(page);
  await page.getByLabel("Search by name").fill(name);
  await page.getByRole("main").getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}
const stillOwed = (page: Page) => page.getByRole("heading", { name: "Still owed to us" });

test("an instructor logs an outing at the dock; the secretary collects what is still owed", async ({
  page,
  suffix,
}) => {
  const [anna, bruno, carla] = [`Anna ${suffix}`, `Bruno ${suffix}`, `Carla ${suffix}`];
  const main = page.getByRole("main");

  await test.step("Ivo logs an outing with three people, one of them paying cash", async () => {
    await openBooksAs(page, ivo);
    // An instructor has no office: the old address opens their own home.
    await expect(page).toHaveURL("/org/acme/me");
    await expect(page.getByRole("link", { name: "Directory" })).toHaveCount(0);
    // An instructor is only offered what an instructor can record.
    await expect(page.getByRole("link", { name: "Expense" })).toHaveCount(0);
    await page.getByRole("link", { name: "Sailing outing" }).click();
    await expect(page.getByRole("heading", { name: "Sailing outing" })).toBeVisible();

    await page.getByRole("button", { name: "Barca 1" }).click();
    // What the instructor is reimbursed is said on the outing, not read off the boat.
    await page.getByRole("button", { name: /uscita scuola.*€40\.00/ }).click();
    // The instructor is the person logging it.
    await expect(main.getByText("Ivo Istruttore")).toBeVisible();
    for (const [index, name] of [anna, bruno, carla].entries()) {
      await page.getByRole("button", { name: "Add a person" }).click();
      const row = page.getByRole("group", { name: `On board ${index + 1}` });
      await row.getByLabel("Person").fill(name);
      await row.getByRole("button", { name: `Add “${name}”` }).click();
      await expect(row.getByText(name)).toBeVisible();
    }
    await page.getByRole("group", { name: "On board 1" }).getByRole("checkbox", { name: "Paid in cash" }).check();
    // Before the tap, the form says what it is about to record, in the sentence the history will show.
    await expect(main.getByRole("status").filter({ hasText: /3 on board, €150\.00 charged/ })).toBeVisible();
    await page.getByRole("button", { name: "Record" }).click();

    await expect(page).toHaveURL(/\/bookkeeping\/operations\//);
    await expect(main.getByText(/3 on board, €150\.00 charged, €50\.00 collected in cash/)).toBeVisible();
    // Back home, it is the last thing they did.
    await page.getByRole("tab", { name: "Home" }).click();
    await expect(page).toHaveURL("/org/acme/me");
    await expect(main.getByRole("listitem").filter({ hasText: "3 on board" }).first()).toBeVisible();
  });

  await test.step("the one who paid owes nothing, the others €50 each", async () => {
    await openBooksAs(page, sara);
    // The secretary keeps the day-to-day books, not the ledger.
    await expect(page.getByRole("link", { name: "Books" })).toHaveCount(0);
    await openStatement(page, anna);
    await expect(stillOwed(page)).toHaveCount(0);

    await openStatement(page, bruno);
    await expect(stillOwed(page)).toBeVisible();
    await expect(main.getByText("€50.00").first()).toBeVisible();
    await expect(main.getByText(/Uscita in barca Barca 1/)).toBeVisible();
  });

  await test.step("Sara records a partial bank payment, and the balance follows", async () => {
    await page.getByRole("link", { name: "Payment received" }).click();
    await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible();
    await hydrated(page);
    // The person comes from the statement; what they owe is already ticked, and its total filled in.
    await expect(main.getByText(bruno)).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /Uscita in barca Barca 1/ })).toBeChecked();
    await expect(page.getByLabel("Amount (€)")).toHaveValue("50.00");
    await page.getByLabel("Amount (€)").fill("20");
    await page.getByRole("button", { name: "Bank transfer" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await expect(main.getByText(`Received €20.00 from ${bruno}.`)).toBeVisible();

    await openStatement(page, bruno);
    await expect(main.getByText("€30.00 of €50.00")).toBeVisible();
    await expect(main.getByText(`Received €20.00 from ${bruno}.`)).toBeVisible();
    // Carla's balance is untouched.
    await openStatement(page, carla);
    await expect(main.getByText("€50.00").first()).toBeVisible();
  });
});

test("what an instructor may not record waits in the inbox for the secretary, and ends in a receipt", async ({
  page,
  suffix,
}) => {
  const dora = `Dora ${suffix}`;
  const main = page.getByRole("main");

  await test.step("Ivo prepares a membership card: it is saved, not recorded", async () => {
    await openBooksAs(page, ivo);
    // Beyond the two forms of the dock, the rest waits in the drawer.
    await page.getByRole("button", { name: "More operations" }).click();
    await page.getByRole("link", { name: /Membership card/ }).click();
    await page.getByLabel("Member").fill(dora);
    await page.getByRole("button", { name: `Add “${dora}”` }).click();
    // Each card shows its price; cards are composable (Club €20 + UISP €30 = €50).
    await page.getByRole("button", { name: /Club.*€20\.00/ }).click();
    await page.getByRole("button", { name: /UISP.*€30\.00/ }).click();
    await page.getByRole("button", { name: "Send for confirmation" }).click();

    await expect(page).toHaveURL(/\/bookkeeping\/inbox/);
    // The inbox shows the sentence an assistant would read back: always Italian.
    await expect(
      main.getByText(new RegExp(`Tessera Club \\+ UISP \\d{4} per ${dora}: 50,00\\s€, da incassare\\.`)),
    ).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: dora }).getByText("Staff")).toBeVisible();
  });

  await test.step("Sara confirms it", async () => {
    await openBooksAs(page, sara);
    // The hub's own link: the sidebar has one too.
    await main.getByRole("link", { name: /^To confirm/ }).click();
    const draft = page.getByRole("listitem").filter({ hasText: dora });
    await draft.getByRole("button", { name: "Confirm and record" }).click();
    await expect(draft).toHaveCount(0);

    await openStatement(page, dora);
    await expect(stillOwed(page)).toBeVisible();
  });

  await test.step("the member pays in full and gets a numbered receipt", async () => {
    await page.getByRole("link", { name: "Payment received" }).click();
    await hydrated(page);
    await expect(page.getByLabel("Amount (€)")).toHaveValue("50.00");
    await page.getByRole("button", { name: "Cash" }).click();
    await page.getByRole("button", { name: "Record" }).click();
    await page.getByRole("link", { name: "Receipt" }).click();

    await expect(page.getByRole("heading", { name: /Receipt no\. \d{4}\/\d{4}/ })).toBeVisible();
    const sheet = page.getByRole("article");
    await expect(sheet).toContainText(dora);
    await expect(sheet).toContainText("Contanti – non detraibile ai fini IRPEF");
    await expect(sheet).toContainText("art. 4, c. 4, D.P.R. 633/1972");
    // The sheet is a legal document in Italian, whatever language the app is in.
    await expect(sheet).toContainText(/Ricevuta n\. \d{4}\/\d{4}/);
    await expect(sheet).toContainText("50,00");

    // Printing: the button calls the browser's print, and on paper only the sheet is left.
    await page.evaluate(() => {
      window.print = () => document.body.setAttribute("data-printed", "");
    });
    await page.getByRole("button", { name: "Print" }).click();
    await expect(page.locator("body[data-printed]")).toHaveCount(1);
    await page.emulateMedia({ media: "print" });
    await expect(sheet).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Organization" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
    await page.emulateMedia({ media: "screen" });

    await openStatement(page, dora);
    await expect(stillOwed(page)).toHaveCount(0);
  });
});

test("the secretary confirms several drafts in one go", async ({ page, suffix }) => {
  const prepared = [`Emma ${suffix}`, `Fabio ${suffix}`];

  await openBooksAs(page, ivo);
  for (const member of prepared) {
    await page.goto("/org/acme/bookkeeping/new/membership");
    await hydrated(page);
    await page.getByLabel("Member").fill(member);
    await page.getByRole("button", { name: `Add “${member}”` }).click();
    await page.getByRole("button", { name: /Club.*€20\.00/ }).click();
    await page.getByRole("button", { name: /UISP.*€30\.00/ }).click();
    await page.getByRole("button", { name: "Send for confirmation" }).click();
    await expect(page).toHaveURL(/\/bookkeeping\/inbox/);
  }

  await openBooksAs(page, sara);
  await page.goto("/org/acme/bookkeeping/inbox");
  await hydrated(page);
  // One question for all of them: it is as many operations in the books.
  await page.getByRole("button", { name: /^Confirm all/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Confirm all/ })
    .click();
  for (const member of prepared) {
    await expect(page.getByRole("listitem").filter({ hasText: member })).toHaveCount(0);
  }
  await openStatement(page, prepared[0] ?? "");
  await expect(stillOwed(page)).toBeVisible();
});

test("the treasurer reads the year in Italian, and downloads it for the accountant", async ({
  page,
  context,
  suffix,
}) => {
  const problems = hydrationProblems(page);
  const main = page.getByRole("main");
  await openBooksAs(page, alice);
  // Leave the English page first: one still hydrating reads the new cookie and reports a mismatch.
  await page.goto("about:blank");
  await context.addCookies([italian]);

  await test.step("the dashboard and the forms are in Italian, straight from the server", async () => {
    await page.goto("/org/acme/bookkeeping");
    await hydrated(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "it");
    await expect(page.getByRole("heading", { name: "Contabilità" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Incasso" }).first()).toBeVisible();
    await expect(
      main.getByText(/3 a bordo, 150,00\s€ addebitati, 50,00\s€ incassati in contanti/).first(),
    ).toBeVisible();

    await page.goto("/org/acme/bookkeeping/new/outing");
    await hydrated(page);
    await expect(page.getByRole("heading", { name: "Uscita in barca" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Barca", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Aggiungi una persona" }).click();
    await expect(
      page.getByRole("group", { name: "A bordo 1" }).getByRole("checkbox", { name: "Pagato in contanti" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Registra" })).toBeVisible();
  });

  await test.step("prices are the treasurer's: a new one is made from another, under a code of its own", async () => {
    await page.goto("/org/acme/bookkeeping");
    await hydrated(page);
    await page.getByRole("link", { name: "Prezzi" }).click();
    await expect(page.getByRole("heading", { name: "Prezzi" })).toBeVisible();
    await hydrated(page);
    await expect(main.getByRole("rowheader", { name: /Tessera UISP 2026/ })).toBeVisible();
    await page.getByRole("button", { name: "vela", exact: true }).click();
    await expect(main.getByRole("rowheader", { name: /Tessera UISP 2026/ })).toHaveCount(0);

    // Far in the future and replacing nothing: the prices every other test uses stay in force.
    await page.getByRole("button", { name: "Azioni per Corso vela base 2026" }).click();
    await page.getByRole("menuitem", { name: "Duplica" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Codice").fill(`vela-base-${suffix}`);
    await dialog.getByLabel("Nome").fill(`Corso vela base ${suffix}`);
    await dialog.getByLabel("Importo (€)").fill("260");
    await dialog.getByLabel("In vigore dal").fill("2099-01-01");
    await dialog.getByRole("checkbox", { name: /Ritira Corso vela base 2026/ }).uncheck();
    // A partner school gets a part of it: added by name, with an amount that has to fit in the price.
    await dialog.getByRole("button", { name: "Fornitore o scuola partner" }).click();
    await dialog.getByRole("searchbox", { name: "Fornitore" }).fill(`Scuola ${suffix}`);
    await dialog.getByRole("button", { name: `Aggiungi “Scuola ${suffix}”` }).click();
    const part = dialog.getByLabel(`di cui a Scuola ${suffix} (€)`);
    await part.fill("300");
    await dialog.getByRole("button", { name: "Nuovo prezzo" }).click();
    await expect(part).toHaveAttribute("aria-invalid", "true");
    await part.fill("100");
    await expect(dialog.getByText(/All'associazione restano: 160,00/)).toBeVisible();
    await dialog.getByRole("button", { name: "Nuovo prezzo" }).click();
    await expect(page.getByText(`Prezzo Corso vela base ${suffix} aggiunto`)).toBeVisible();
    await expect(main.getByRole("rowheader", { name: new RegExp(`VELA-BASE-${suffix}`, "i") })).toBeVisible();
    await expect(main.getByText(new RegExp(`Scuola ${suffix} 100,00`))).toBeVisible();
  });

  await test.step("the books balance, and the cash report matches the money actually held", async () => {
    await page.goto("/org/acme/bookkeeping");
    await hydrated(page);
    await main.getByRole("link", { name: "Libri contabili" }).click();
    await expect(page.getByRole("heading", { name: "Libri contabili" })).toBeVisible();
    await page.getByRole("tab", { name: "Bilancio di verifica" }).click();
    await expect(main.getByText("Quadra", { exact: true })).toBeVisible();

    await page.getByRole("tab", { name: "Report fiscali" }).click();
    await expect(page.getByRole("table", { name: "Entrate" })).toContainText("Quote associative");
    await expect(main.getByText(/Quadra con cassa, banca e POS/)).toBeVisible();
  });

  await test.step("the workbook and the Beancount ledger download for the accountant", async () => {
    const saved = async (item: RegExp) => {
      await page.getByRole("button", { name: "Esporta" }).click();
      const started = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: item }).click();
      const download = await started;
      return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
    };

    const workbook = await saved(/^Cartella Excel \d{4}$/);
    expect(workbook.name).toMatch(/^acme-contabilita-\d{4}\.xlsx$/);
    // A zip, as every .xlsx is; the integration suite reads its sheets back.
    expect(workbook.bytes.subarray(0, 2).toString()).toBe("PK");

    const ledger = await saved(/^Registro Beancount \d{4}$/);
    expect(ledger.name).toMatch(/^acme-\d{4}\.beancount$/);
    const text = ledger.bytes.toString("utf8");
    expect(text).toContain('option "operating_currency" "EUR"');
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2} balance Assets:Liquidita:Cassa {2}-?\d+\.\d{2} EUR$/m);
  });

  await test.step("the accrual view is one tap away", async () => {
    await page.getByRole("button", { name: "Per competenza" }).click();
    await expect(page).toHaveURL(/mode=accrual/);
    await expect(page.getByRole("button", { name: "Per competenza" })).toHaveAttribute("aria-pressed", "true");
    await expect(main.getByText(/Quadra con cassa/)).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});

test("a partner school is owed its part of a course, and less when a student drops out", async ({ page, suffix }) => {
  const main = page.getByRole("main");
  const [school, student] = [`Scuola ${suffix}`, `Dora ${suffix}`];
  await openBooksAs(page, alice);

  // The price form and the enrolment form have tests of their own: here they are only the setting.
  const post = async (path: string, data: object) => {
    const headers = { origin: new URL(page.url()).origin };
    const response = await page.request.post(`/api/rest/orgs/acme${path}`, { data, headers });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const add = async (party: object): Promise<string> =>
    (await post("/directory/parties", { ...party, idempotencyKey: crypto.randomUUID() })).id;
  const schoolId = await add({ kind: "organization", displayName: school, tags: ["supplier"] });
  const member = await add({ kind: "person", displayName: student, tags: [] });
  const pickers = await page.request.get("/api/rest/orgs/acme/bookkeeping/pickers");
  const course = (await pickers.json()).courses.find((row: { templateKind: string }) => row.templateKind === "patente");
  const price = `PAT-${suffix}`.toUpperCase();
  await post("/bookkeeping/prices", {
    kind: "licence_course",
    code: price,
    name: `Patente ${suffix}`,
    grossAmountCents: 70_000,
    validFrom: "2026-01-01",
    // Not offered to the other tests' enrolments, which take the price of their track.
    tags: ["corso"],
    shares: { [schoolId]: 25_000 },
  });
  const date = new Date().toISOString().slice(0, 10);
  await post("/bookkeeping/operations", {
    recipeId: "course_enrollment",
    idempotencyKey: crypto.randomUUID(),
    input: { member, course: course.id, price, date },
  });

  await openStatement(page, school);
  const owed = main.getByRole("listitem").filter({ hasText: student });
  await expect(owed).toContainText("€250.00");
  await main.getByRole("link", { name: "Owe a supplier less" }).click();
  await expect(page.getByRole("heading", { name: "Owe a supplier less" })).toBeVisible();
  await hydrated(page);

  // Nothing is ticked by itself: taking everything off is the exception.
  const bill = main.getByRole("checkbox", { name: new RegExp(student) });
  await expect(bill).not.toBeChecked();
  await bill.check();
  const amount = main.getByLabel(/^Amount/);
  await expect(amount).toHaveValue("250.00");
  await amount.fill("100");
  await main.getByLabel("Reason").fill("Dropped out halfway");
  await main.getByRole("button", { name: "Record" }).click();
  await expect(main.getByText(`€100.00 less owed to ${school}: Dropped out halfway.`)).toBeVisible();

  await openStatement(page, school);
  await expect(owed).toContainText("€150.00");
});

test("a course with a price of its own is charged at that price, not at its template's", async ({ page, suffix }) => {
  const main = page.getByRole("main");
  await openBooksAs(page, alice);
  const templates = await (await page.request.get("/api/rest/orgs/acme/courses/templates")).json();
  const template = templates.find((row: { code: string }) => row.code === "VELA-BASE");
  const name = `Vela base ${suffix}`;
  const created = await page.request.post("/api/rest/orgs/acme/courses", {
    headers: { origin: new URL(page.url()).origin },
    // What the "start a course" form saves: the template's price code, and the amount typed over it.
    data: {
      code: `VB-${suffix}`.toUpperCase(),
      name,
      templateId: template.id,
      defaultPriceCode: template.defaultPriceCode,
      defaultPriceCents: 19_900,
    },
  });
  expect(created.ok(), await created.text()).toBe(true);

  await page.goto("/org/acme/bookkeeping/new/course_enrollment");
  await hydrated(page);
  await main.getByLabel("Member").fill(`Zoe ${suffix}`);
  await main.getByRole("button", { name: `Add “Zoe ${suffix}”` }).click();
  await main.getByRole("button", { name }).click();
  await expect(main.getByRole("status").getByText(`enrolled in ${name}: €199.00`)).toBeVisible();
  await page.getByRole("button", { name: "Record" }).click();
  await expect(main.getByText(`enrolled in ${name}: €199.00`)).toBeVisible();
});

test("the secretary invites a new instructor to the dashboard from the directory", async ({ page, suffix }) => {
  const elena = `Elena ${suffix}`;
  const main = page.getByRole("main");
  await openBooksAs(page, sara);

  await test.step("Sara adds Elena as an instructor", async () => {
    await page.goto("/org/acme/directory");
    await hydrated(page);
    await page.getByRole("button", { name: "Add someone" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("First name").fill("Elena");
    await dialog.getByLabel("Last name").fill(suffix);
    await dialog.getByRole("button", { name: "Instructor" }).click();
    await dialog.getByRole("button", { name: "Add someone" }).click();
    await expect(page.getByRole("heading", { name: elena })).toBeVisible();
  });

  await test.step("an admin may only grant member or auditor access; the invitation can be withdrawn", async () => {
    await page.getByRole("tab", { name: "Dashboard access" }).click();
    await expect(main.getByText("No access")).toBeVisible();
    await expect(main.getByRole("button", { name: "Admin" })).toHaveCount(0);
    await page.getByLabel("Email", { exact: true }).fill(`elena.${suffix}@example.com`.toLowerCase());
    await page.getByRole("button", { name: "Send invitation" }).click();
    await expect(main.getByText("Invited", { exact: true })).toBeVisible();
    await expect(main.getByText(/as Member, until/)).toBeVisible();

    await page.getByRole("button", { name: "Cancel invitation" }).click();
    await expect(main.getByText("No access")).toBeVisible();
  });

  await test.step("the staff tab shows who can sign in", async () => {
    await page.goto("/org/acme/directory?tab=staff");
    await hydrated(page);
    await expect(main.getByRole("row", { name: new RegExp(elena) })).toContainText("No access");
    await expect(main.getByRole("row", { name: /Ivo Istruttore/ })).toContainText("Instructor");
  });

  await test.step("a column heading sorts the list, and again reverses it", async () => {
    await page.goto("/org/acme/directory?tab=all");
    await hydrated(page);
    const heading = main.getByRole("columnheader", { name: "Name" });
    await heading.getByRole("button").click();
    await heading.getByRole("button").click();
    await expect(heading).toHaveAttribute("aria-sort", "descending");
    const names = await main.locator("tbody th").allInnerTexts();
    expect(names.length).toBeGreaterThan(1);
    expect(names).toEqual([...names].sort((a, b) => b.localeCompare(a)));
  });
});

test("a netting takes what fits in what is paid, whichever side is ticked first", async ({ page }) => {
  await openBooksAs(page, alice);
  // The lists are made up and nothing is recorded: this is about the form's own arithmetic.
  const item = (id: string, direction: string, cents: number) => ({
    id,
    itemDate: "2026-06-01",
    description: id,
    originalAmountCents: cents,
    openCents: cents,
    direction,
    controlAccountCode: direction === "payable" ? "2010" : "1200",
  });
  await page.route("**/api/rpc/bookkeeping/openItems", async (route) => {
    const { direction } = route.request().postDataJSON().json;
    const items =
      direction === "payable"
        ? [item("first", direction, 4000), item("second", direction, 4000)]
        : [item("rental", direction, 6000)];
    await route.fulfill({ json: { json: items } });
  });
  let sent: Record<string, unknown> | undefined;
  await page.route("**/api/rpc/bookkeeping/submitOperation", async (route) => {
    sent = route.request().postDataJSON().json.input;
    await route.abort();
  });

  await page.goto("/org/acme/bookkeeping/new/instructor_payment");
  await hydrated(page);
  await page.getByRole("searchbox", { name: "Instructor" }).fill("Ivo");
  await page.getByRole("button", { name: "Ivo Istruttore" }).click();
  const paid = page.getByRole("group", { name: "What is being paid" }).getByRole("checkbox");
  const owed = page.getByRole("group", { name: "Deduct what they owe" }).getByRole("checkbox");

  // What the instructor is owed starts ticked. With only the first 40.00 paid, 40.00 of the 60.00 fits.
  await paid.nth(1).uncheck();
  await owed.check();
  await expect(page.getByText("Netted: €40.00")).toBeVisible();
  // Paying the second as well makes room for all of it, and the tick was never touched.
  await paid.nth(1).check();
  await expect(page.getByText("Netted: €60.00")).toBeVisible();
  await page.getByRole("button", { name: "Record" }).click();
  await expect.poll(() => sent?.arNettingAllocations).toEqual([{ openItemId: "rental", amountCents: 6000 }]);
});

test("boats and courses have pages of their own; a chartered boat is offered for an outing", async ({
  page,
  suffix,
}) => {
  const boat = `Charter ${suffix}`;
  const main = page.getByRole("main");
  await openBooksAs(page, sara);

  await page.getByRole("link", { name: "Boats", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Boats" })).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Code").fill(`C${suffix}`);
  await dialog.getByLabel("Name").fill(boat);
  await dialog.getByRole("button", { name: "Chartered" }).click();
  await dialog.getByLabel("Tags, separated by commas").fill("Crociera, Bavaria 40");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText(`C${suffix} · Chartered · crociera · bavaria 40`)).toBeVisible();

  // In use from the moment it is saved: the outing form offers it.
  await page.goto("/org/acme/bookkeeping/new/outing");
  await hydrated(page);
  await expect(page.getByRole("button", { name: boat })).toBeVisible();

  await page.getByRole("link", { name: "Courses", exact: true }).click();
  await expect(main.getByText("Corso vela base maggio 2026", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Templates" }).click();
  await expect(main.getByText("Corso vela base", { exact: true })).toBeVisible();
});
