import { env } from "cloudflare:workers";
import { type AppRouterClient, generateOpenApiSpec, openApiHandler } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { checkBeancount, readXlsx } from "@capp/core/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { acme, balance, createActors, rows, scalar, signIn } from "./ledger.ts";
import { sessionCookie } from "./session.ts";

// The accountant's workbench and the downloads, checked against raw SQL over the ledger: every
// view must tie out to the postings, and every export must read back to the same numbers.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivo: AppRouterClient;
/** Bob: audits Acme, owns Globex. */
let bob: AppRouterClient;
let actors: ReturnType<typeof createActors>;
const year = { ...acme, year: 2026 };
const forbidden = { code: "FORBIDDEN", status: 403 };

/** Raw closing balance of every account up to a date, by code. */
const closingByCode = async (to: string) =>
  new Map(
    (
      await rows<{ code: string; cents: number }>(
        `select a.code, sum(p.amount_cents) as cents from bk_postings p
         join bk_journal_entries j on j.id = p.journal_entry_id and j.status = 'posted'
         join bk_accounts a on a.id = p.account_id
         where p.organization_id = 'org_acme' and j.entry_date <= ? group by a.code`,
        to,
      )
    ).map((row) => [row.code, row.cents]),
  );

beforeAll(async () => {
  await seed(createDb(env.DB));
  await env.DB.prepare(
    "insert into member (id, organization_id, user_id, role, created_at) values ('mem_acme_bob', 'org_acme', 'usr_bob', 'auditor', 0)",
  ).run();
  await env.DB.prepare("update organization set metadata = ? where id = 'org_acme'")
    .bind(JSON.stringify({ bookkeeping: { tags: ["it-asd", "regime-398", "bollo-exempt"] } }))
    .run();
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivo = await signIn("ivo@example.com");
  bob = await signIn("bob@example.com");
  actors = createActors(alice);
  const pickers = await alice.bookkeeping.getPickers(acme);
  const boat = (code: string) => pickers.boats.find((candidate) => candidate.code === code)?.id;

  // A season in miniature: a card, an outing with a deposit, a payment, an expense, a sale, and
  // one operation the year after.
  const anna = await actors.person("Anna Libri");
  const company = await actors.person("Velatech S.r.l.", { tags: ["customer"] });
  await actors.post("membership", {
    member: anna,
    date: "2026-01-15",
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: true,
    paymentMethod: "cash",
  });
  const annaUisp = String(
    await scalar(
      "select id from dir_memberships where party_id = ? and card_type = 'UISP' and status = 'active'",
      anna,
    ),
  );
  await alice.memberships.markCardIssued({
    ...acme,
    membershipId: annaUisp,
    externalCardNumber: "UISP-ANNA-2026",
    issuancePriceCode: "EMISSIONE-UISP-SOCIO-2026",
    date: "2026-01-20",
  });
  await actors.post("boat_rental", {
    party: anna,
    boat: boat("B4"),
    date: "2026-06-01",
    depositCents: 20_000,
    depositMethod: "bank_transfer",
  });
  await actors.post("member_payment", { party: anna, date: "2026-06-15", amountCents: 5000, method: "cash" });
  await actors.post("expense", {
    expenseAccountCode: "5040",
    fiscalNature: "institutional",
    notes: "Cime",
    date: "2026-07-07",
    amountCents: 8000,
    boat: boat("B1"),
    paidNow: true,
    paymentMethod: "bank_transfer",
  });
  await actors.post("commercial_sale", {
    customer: company,
    date: "2026-09-10",
    description: "Team building",
    totalCents: 122_000,
    incomeAccountCode: "4110",
    dueDate: "2026-10-10",
    invoiceRef: "FT 2026/1",
    paidNow: false,
  });
  await actors.post("member_payment", { party: anna, date: "2027-02-01", amountCents: 1000, method: "cash" });
});

describe("the books", () => {
  test("the trial balance ties out to the postings, and debits equal credits", async () => {
    const trial = await alice.bookkeeping.books.trialBalance(year);
    expect(trial).toMatchObject({ from: "2026-01-01", to: "2026-12-31", balanced: true });
    expect(trial.totals.debitCents).toBe(trial.totals.creditCents);
    expect(trial.totals.closingCents).toBe(0);
    const raw = await closingByCode("2026-12-31");
    for (const line of trial.lines) expect(line.closingCents, line.code).toBe(raw.get(line.code) ?? 0);
    expect(trial.lines.find((line) => line.code === "1000")?.closingCents).toBe(10_000);

    // A dimension narrows every view to the postings that carry it.
    const commercial = await alice.bookkeeping.books.trialBalance({ ...year, fiscalNature: "commercial" });
    expect(commercial.lines.find((line) => line.code === "4110")?.closingCents).toBe(-100_000);
    expect(commercial.lines.some((line) => line.code === "4010")).toBe(false);
  });

  test("the balance sheet balances, with the year's result from the income statement", async () => {
    const [sheet, income] = await Promise.all([
      alice.bookkeeping.books.balanceSheet(year),
      alice.bookkeeping.books.incomeStatement(year),
    ]);
    expect(sheet.isBalanced).toBe(true);
    expect(sheet.assets.totalCents).toBe(sheet.totalLiabilitiesAndEquityCents);
    expect(sheet.assets.totalCents).toBe(await balance(["1000", "1010", "1030", "1200", "1210"]));
    expect(sheet.currentResultCents).toBe(income.result.totalCents);
    expect(income.months).toHaveLength(12);
    expect(income.income.total.commercialCents).toBe(100_000);
    expect(income.income.lines.find((line) => line.code === "4110")?.monthly[8]).toBe(100_000);

    // The year after carries 2026's result as a prior year's.
    const next = await alice.bookkeeping.books.balanceSheet({ ...acme, year: 2027 });
    expect(next).toMatchObject({ isBalanced: true, priorYearsResultCents: income.result.totalCents });
  });

  test("the journal pages through every entry once, newest first, and searches", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await alice.bookkeeping.books.journal({ ...year, limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...page.entries.map((entry) => entry.id));
      for (const entry of page.entries) expect(entry.postings.reduce((sum, p) => sum + p.amountCents, 0)).toBe(0);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(
      Number(
        await scalar(
          "select count(*) from bk_journal_entries where organization_id = 'org_acme' and status = 'posted' and entry_date between '2026-01-01' and '2026-12-31'",
        ),
      ),
    );
    const [first] = (await alice.bookkeeping.books.journal(year)).entries;
    expect(first?.entryDate).toBe("2026-09-10");
    expect(first?.postings[0]).toMatchObject({ accountCode: "1210", partyName: "Velatech S.r.l." });

    const found = await alice.bookkeeping.books.journal({ ...year, q: "FT 2026/1" });
    expect(found.entries.map((entry) => entry.entryDate)).toEqual(["2026-09-10"]);
    const onBoat = await alice.bookkeeping.books.journal({
      ...year,
      boatId: (await alice.bookkeeping.getPickers(acme)).boats.find((boat) => boat.code === "B1")?.id,
    });
    expect(onBoat.entries.map((entry) => entry.entryDate)).toEqual(["2026-07-07"]);
  });

  test("an account's register runs to its balance; cash and bank postings get reconciled", async () => {
    const bank = await alice.bookkeeping.books.accountRegister({ ...year, code: "1010" });
    expect(bank.account).toMatchObject({ code: "1010", isLiquid: true });
    expect(bank.closingCents).toBe((await closingByCode("2026-12-31")).get("1010"));
    expect(bank.lines.at(-1)?.balanceCents).toBe(bank.closingCents);
    expect(bank.lines.every((line) => line.reconciledAt === null)).toBe(true);

    const ids = bank.lines.map((line) => line.id);
    await expect(
      alice.bookkeeping.books.reconcile({ ...acme, accountCode: "1010", postingIds: ids, reconciled: true }),
    ).resolves.toMatchObject({ count: ids.length });
    expect(
      Number(
        await scalar(
          `select count(*) from bk_postings where reconciled_at is not null and id in (${ids.map(() => "?").join(",")})`,
          ...ids,
        ),
      ),
    ).toBe(ids.length);
    const after = await alice.bookkeeping.books.accountRegister({ ...year, code: "1010" });
    expect(after.lines.every((line) => line.reconciledAt !== null)).toBe(true);
    await alice.bookkeeping.books.reconcile({
      ...acme,
      accountCode: "1010",
      postingIds: ids.slice(0, 1),
      reconciled: false,
    });
    expect(
      (await alice.bookkeeping.books.accountRegister({ ...year, code: "1010" })).lines[0]?.reconciledAt,
    ).toBeNull();

    // Receivables are not reconciled against a bank statement; postings of another account are untouched.
    const receivable = (await alice.bookkeeping.books.accountRegister({ ...year, code: "1200" })).lines.map(
      (line) => line.id,
    );
    await expect(
      alice.bookkeeping.books.reconcile({ ...acme, accountCode: "1200", postingIds: receivable, reconciled: true }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      alice.bookkeeping.books.reconcile({ ...acme, accountCode: "1000", postingIds: receivable, reconciled: true }),
    ).resolves.toMatchObject({ count: 0 });
    expect(
      Number(
        await scalar(
          "select count(*) from bk_postings p join bk_accounts a on a.id = p.account_id where a.code = '1200' and p.reconciled_at is not null",
        ),
      ),
    ).toBe(0);
  });

  test("open items as they stood on a day, by age, with deposits held beside them", async () => {
    const report = await alice.bookkeeping.books.openItems({ ...acme, asOf: "2026-12-31" });
    // 2027's payment is not yet in: what was open at year end ties to the receivables' balance.
    expect(report.items.map((item) => [item.partyName, item.openCents, item.bucket])).toEqual([
      ["UISP", 800, "days_over_90"],
      ["Anna Libri", 10_000, "days_over_90"],
      ["Velatech S.r.l.", 122_000, "days_61_90"],
    ]);
    expect(report.receivable.days_61_90).toBe(122_000);
    const raw = await closingByCode("2026-12-31");
    expect(
      report.items.filter((item) => item.direction === "receivable").reduce((sum, item) => sum + item.openCents, 0),
    ).toBe((raw.get("1200") ?? 0) + (raw.get("1210") ?? 0));
    expect(report.deposits).toEqual([expect.objectContaining({ partyName: "Anna Libri", heldCents: 20_000 })]);

    expect(
      (await alice.bookkeeping.books.openItems({ ...acme, asOf: "2027-12-31" })).items.find(
        (item) => item.partyName === "Anna Libri",
      )?.openCents,
    ).toBe(9000);
    expect(
      (await alice.bookkeeping.books.openItems({ ...acme, asOf: "2026-05-31" })).items.filter(
        (item) => item.direction === "receivable",
      ),
    ).toEqual([]);
    // A balance sheet is of the whole books, never of a slice.
    await expect(alice.bookkeeping.books.balanceSheet({ ...year, boatId: "bot_x" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  test("the dashboard's health strip: cash, bank, what is owed to us and what we owe, for officers too", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
    const upToToday = await closingByCode(today);
    const payable = await rows<{ code: string }>(
      "select code from bk_accounts where organization_id = 'org_acme' and subledger_kind = 'ap'",
    );
    const overview = await sara.bookkeeping.overview(acme);
    expect(overview).toEqual({
      cashCents: upToToday.get("1000") ?? 0,
      bankCents: upToToday.get("1010") ?? 0,
      receivablesCents: (upToToday.get("1200") ?? 0) + (upToToday.get("1210") ?? 0),
      // A liability's balance is a credit: owed money reads positive.
      payablesCents: 0 - payable.reduce((total, { code }) => total + (upToToday.get(code) ?? 0), 0),
    });
    expect(overview.payablesCents).toBeGreaterThan(0);
    await expect(ivo.bookkeeping.overview(acme)).rejects.toMatchObject(forbidden);
  });

  test("only the owner and the auditor open the books; only the owner reconciles", async () => {
    await expect(bob.bookkeeping.books.trialBalance(year)).resolves.toMatchObject({ balanced: true });
    await expect(
      bob.bookkeeping.books.reconcile({ ...acme, accountCode: "1010", postingIds: ["x"], reconciled: true }),
    ).rejects.toMatchObject(forbidden);
    for (const client of [sara, ivo]) {
      await expect(client.bookkeeping.books.trialBalance(year)).rejects.toMatchObject(forbidden);
      await expect(client.bookkeeping.exports.beancount(year)).rejects.toMatchObject(forbidden);
    }
    await expect(ivo.directory.exportExcel(acme)).rejects.toMatchObject(forbidden);
    // Bob owns Globex: its books know nothing of Acme's.
    const globex = await bob.bookkeeping.books.trialBalance({ orgSlug: "globex", year: 2026 });
    expect(globex.lines.every((line) => line.closingCents === 0)).toBe(true);
    await expect(alice.bookkeeping.books.trialBalance({ orgSlug: "globex", year: 2026 })).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe("the exports", () => {
  test("the workbook reads back to the same numbers as the books", async () => {
    const { headers, body } = await alice.bookkeeping.exports.xlsx(year);
    expect(headers["content-disposition"]).toBe('attachment; filename="acme-contabilita-2026.xlsx"');
    const book = readXlsx(new Uint8Array(await body.arrayBuffer()));
    expect(book.names).toEqual([
      "Rendiconto_Cassa",
      "Prima_Nota_Cassa",
      "Conto_Economico",
      "Stato_Patrimoniale",
      "Bilancio_Verifica",
      "Libro_Giornale",
      "Partite_Aperte",
      "Registro_IVA_Minori",
    ]);

    const trial = await alice.bookkeeping.books.trialBalance(year);
    const sheet = book.sheets.find((candidate) => candidate.name === "Bilancio_Verifica");
    const rowOf = (code: string) => [...(sheet?.cells ?? [])].find(([, cell]) => cell.value === code)?.[0].slice(1);
    for (const line of trial.lines) {
      expect(Number(sheet?.cells.get(`F${rowOf(line.code)}`)?.value) * 100, line.code).toBeCloseTo(line.closingCents);
    }
    const totals = trial.lines.length + 2;
    expect(sheet?.cells.get(`D${totals}`)).toMatchObject({ formula: `SUM(D2:D${totals - 1})` });
    expect(Number(sheet?.cells.get(`D${totals}`)?.value) * 100).toBeCloseTo(trial.totals.debitCents);

    const journal = book.sheets.find((candidate) => candidate.name === "Libro_Giornale");
    const postingCount = Number(
      await scalar(
        "select count(*) from bk_postings p join bk_journal_entries j on j.id = p.journal_entry_id where j.status = 'posted' and p.organization_id = 'org_acme' and j.entry_date like '2026-%'",
      ),
    );
    expect(journal?.cells.get(`H${postingCount + 2}`)?.value).toBe(journal?.cells.get(`I${postingCount + 2}`)?.value);
    expect(journal?.cells.get("C2")?.value).toContain("Tessera");

    // The year-end open items: none raised later, and the receivables tie to the books.
    const open = book.sheets.find((candidate) => candidate.name === "Partite_Aperte");
    const openRows = [...(open?.cells ?? [])].filter(([ref, cell]) => /^A\d+$/.test(ref) && cell.value === "Credito");
    expect(openRows).toHaveLength(2);
    const residuo = openRows.reduce((sum, [ref]) => sum + Number(open?.cells.get(`G${ref.slice(1)}`)?.value) * 100, 0);
    const raw = await closingByCode("2026-12-31");
    expect(residuo).toBeCloseTo((raw.get("1200") ?? 0) + (raw.get("1210") ?? 0));

    // One sheet on its own.
    const single = await alice.bookkeeping.exports.xlsx({ ...year, sheet: "Partite_Aperte" });
    expect(single.headers["content-disposition"]).toContain("acme-partite-aperte-2026.xlsx");
    expect(readXlsx(new Uint8Array(await single.body.arrayBuffer())).names).toEqual(["Partite_Aperte"]);
  });

  test("the Beancount ledger balances and asserts the books' closing balances", async () => {
    const { headers, body } = await bob.bookkeeping.exports.beancount(year);
    expect(headers["content-disposition"]).toContain("acme-2026.beancount");
    const text = await body.text();
    expect(checkBeancount(text)).toEqual([]);
    expect(text).toContain("2027-01-01 balance Assets:Liquidita:Cassa  100.00 EUR");
    expect(text).toContain('  entry: "2026/');
    expect(await (await alice.bookkeeping.exports.beancount(year)).body.text()).toBe(text);

    const next = await (await alice.bookkeeping.exports.beancount({ ...acme, year: 2027 })).body.text();
    expect(checkBeancount(next)).toEqual([]);
    expect(next).toContain('"Saldi di apertura"');
    expect(next).toContain("2028-01-01 balance Assets:Liquidita:Cassa  110.00 EUR");
  });

  test("the address book exports as filtered, with its balances", async () => {
    const parties = await alice.directory.listParties({ ...acme, balance: "receivable" });
    const { headers, body } = await alice.directory.exportExcel({ ...acme, balance: "receivable" });
    expect(headers["content-disposition"]).toMatch(
      /^attachment; filename="acme-rubrica-saldi-\d{4}-\d{2}-\d{2}\.xlsx"$/,
    );
    const [sheet] = readXlsx(new Uint8Array(await body.arrayBuffer())).sheets;
    expect(sheet?.name).toBe("Rubrica_Saldi");
    const names = [...(sheet?.cells ?? [])].filter(([ref]) => /^A\d+$/.test(ref)).map(([, cell]) => cell.value);
    expect(names).toEqual(["Nome / Ragione sociale", ...parties.map((party) => party.displayName), "Totale"]);
    const total = parties.reduce((sum, party) => sum + party.balances.receivableDueCents, 0);
    expect(Number(sheet?.cells.get(`H${parties.length + 2}`)?.value) * 100).toBeCloseTo(total);
    await expect(bob.directory.exportExcel(acme)).resolves.toBeDefined();
  });

  test("over REST a download is a file to save, and the spec describes it", async () => {
    const headers = new Headers({ cookie: await sessionCookie("alice@example.com") });
    const request = new Request("http://localhost/api/rest/orgs/acme/bookkeeping/exports/beancount?year=2026", {
      headers,
    });
    const { response } = await openApiHandler.handle(request, {
      prefix: "/api/rest",
      context: createAppContext(headers),
    });
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-disposition")).toBe('attachment; filename="acme-2026.beancount"');
    expect(response?.headers.get("content-type")).toContain("text/plain");
    expect(checkBeancount((await response?.text()) ?? "")).toEqual([]);

    const spec = await generateOpenApiSpec("http://localhost/api/rest");
    expect(Object.keys(spec.paths ?? {})).toEqual(
      expect.arrayContaining([
        "/orgs/{orgSlug}/bookkeeping/exports/xlsx",
        "/orgs/{orgSlug}/bookkeeping/books/accounts/{code}",
        "/orgs/{orgSlug}/directory/exports/xlsx",
      ]),
    );
  });
});
