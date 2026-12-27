import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { DEMO_ORG, seed, seedRealisticDemo } from "@capp/api/testing";
import type { StoragePort } from "@capp/core";
import { checkBeancount, readXlsx } from "@capp/core/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { key, rows, scalar, signIn } from "./ledger.ts";
import { sessionCookie } from "./session.ts";

const org = { orgSlug: DEMO_ORG.slug };
const orgId = DEMO_ORG.id;

function createBucketStorage(): StoragePort {
  const bucket = env.BUCKET;
  return {
    async put(storageKey, body, options) {
      const object = await bucket.put(storageKey, body, {
        ...(options?.contentType ? { httpMetadata: { contentType: options.contentType } } : {}),
        ...(options?.customMetadata ? { customMetadata: options.customMetadata } : {}),
      });
      return { key: object.key, size: object.size, etag: object.etag };
    },
    async get(storageKey) {
      const object = await bucket.get(storageKey);
      if (!object) return null;
      const contentType = object.httpMetadata?.contentType;
      return { body: object.body, size: object.size, etag: object.etag, ...(contentType ? { contentType } : {}) };
    },
    async delete(storageKey) {
      await bucket.delete(storageKey);
    },
    async list(prefix, options) {
      const page = await bucket.list({ prefix, ...options });
      return { keys: page.objects.map((object) => object.key), ...(page.truncated ? { cursor: page.cursor } : {}) };
    },
  };
}

const balanceOf = async (codes: string[], partyId?: string) => {
  const placeholders = codes.map(() => "?").join(",");
  const value = await scalar(
    `select coalesce(sum(p.amount_cents), 0)
     from bk_postings p
     join bk_journal_entries j on j.id = p.journal_entry_id
     join bk_accounts a on a.id = p.account_id
     where p.organization_id = ? and j.status = 'posted' and a.code in (${placeholders})${partyId ? " and p.party_id = ?" : ""}`,
    orgId,
    ...codes,
    ...(partyId ? [partyId] : []),
  );
  return Number(value ?? 0);
};

let alice: AppRouterClient;
let chiara: AppRouterClient;
let chiaraPartyId = "";

beforeAll(async () => {
  const seeded = await seedRealisticDemo({ db: createDb(env.DB), storage: createBucketStorage() });
  expect(seeded.skipped).toBe(false);
  expect(seeded.operationCount).toBeGreaterThanOrEqual(180);

  // Idempotent on second run.
  const second = await seedRealisticDemo({ db: createDb(env.DB), storage: createBucketStorage() });
  expect(second).toEqual({ skipped: true, orgSlug: DEMO_ORG.slug });

  alice = await signIn("alice@example.com");
  chiara = await signIn("chiara@example.com");
  const chiaraParty = await alice.directory.listParties({ ...org, q: "Chiara Conti" });
  chiaraPartyId = chiaraParty.find((p) => p.displayName === "Chiara Conti")?.id ?? "";
  expect(chiaraPartyId).not.toBe("");
}, 60_000);

describe("realistic 3-year demo seed stress test (vela-demo)", () => {
  test("scale, closed periods, and live workbench items are populated", async () => {
    const partyCount = await scalar("select count(*) from dir_parties where organization_id = ?", orgId);
    const postedOps = await scalar(
      "select count(*) from bk_operations where organization_id = ? and status = 'posted'",
      orgId,
    );
    const draftOps = await scalar(
      "select count(*) from bk_operations where organization_id = ? and status = 'draft'",
      orgId,
    );
    const voidedOps = await scalar(
      "select count(*) from bk_operations where organization_id = ? and status = 'voided'",
      orgId,
    );
    const closedPeriods = await rows<{ fiscal_year: number }>(
      "select fiscal_year from bk_periods where organization_id = ? and status = 'closed' order by fiscal_year",
      orgId,
    );
    expect(partyCount).toBeGreaterThanOrEqual(25);
    expect(postedOps).toBeGreaterThanOrEqual(180);
    expect(draftOps).toBe(2);
    expect(voidedOps).toBe(1);
    expect(closedPeriods.map((p) => p.fiscal_year)).toEqual([2024, 2025]);

    const requests = await alice.memberships.listRequests({ ...org, status: "submitted" });
    expect(requests).toHaveLength(2);
    expect(requests.some((r) => r.matchReason === "email")).toBe(true);
    expect(requests.some((r) => r.hasMedicalCert)).toBe(true);

    const pendingCerts = await alice.memberships.listMedicalCerts({ ...org, status: "pending_review" });
    expect(pendingCerts).toHaveLength(2);

    const toIssue = await alice.memberships.listFederationCards({ ...org, status: "to_issue" });
    expect(toIssue.length).toBeGreaterThanOrEqual(2);
  });

  test("Chiara Conti's 3-year lifecycle: cards, certs, courses, receipts, and instructor netting", async () => {
    const dashboard = await chiara.portal.getDashboard(org);
    expect(dashboard.linked).toBe(true);
    if (!dashboard.linked) return;

    // Cards span 2024–2027 including staggered September Club + UISP and January FIV.
    const cardKeys = dashboard.cards.map((c) => `${c.seasonYear}:${c.cardType}:${c.status}`);
    expect(cardKeys).toContain("2024:CLUB:active");
    expect(cardKeys).toContain("2024:UISP:active");
    expect(cardKeys).toContain("2025:CLUB:active");
    expect(cardKeys).toContain("2025:UISP:active");
    expect(cardKeys).toContain("2025:FIV:active");
    expect(cardKeys).toContain("2026:CLUB:active");
    expect(cardKeys).toContain("2026:UISP:active");
    expect(cardKeys).toContain("2026:FIV:active");
    expect(cardKeys).toContain("2027:CLUB:active");
    expect(cardKeys).toContain("2027:UISP:active");

    // Competitive medical certificate is valid and downloadable from R2 as a real PDF.
    expect(dashboard.medicalCertSummary.valid).toBe(true);
    const certId = dashboard.medicalCertSummary.latestCertId ?? "";
    expect(certId).not.toBe("");
    const downloaded = await alice.memberships.downloadMedicalCert({ ...org, certId });
    const bytes = new Uint8Array(await downloaded.body.arrayBuffer());
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");

    // Enrolled across Patente Oltre, Perfezionamento, and 3 lessons of Corso Avanzato.
    const courses = dashboard.enrollments.map((e) => e.courseName);
    expect(courses).toContain("Patente nautica gennaio 2024");
    // The licence in two halves, and the outings of both courses all used.
    const licence = dashboard.enrollments.filter((e) => e.courseName === "Patente nautica gennaio 2024");
    expect(new Set(licence.map((e) => e.variant))).toEqual(new Set([null, "oltre"]));
    expect(dashboard.outingsLeft).toBe(0);
    expect(courses).toContain("Corso vela perfezionamento settembre 2024");
    expect(courses.filter((n) => n === "Corso vela avanzato marzo 2025")).toHaveLength(3);

    // Receipts were issued across her bank/cash/POS payments.
    expect(dashboard.receipts.length).toBeGreaterThanOrEqual(8);

    // CRM split: preferred contact email differs from login email; multiple addresses & patente identifier stored.
    expect(dashboard.loginEmail).toBe("chiara@example.com");
    expect(dashboard.contacts.find((c) => c.channel === "email" && c.isPreferred)?.value).toBe(
      "chiara.vela@example.com",
    );
    expect(dashboard.addresses).toHaveLength(2);
    expect(dashboard.identifiers.some((i) => i.kind === "nautical_licence")).toBe(true);
    expect(dashboard.consents.filter((c) => c.granted)).toHaveLength(3);

    // Seeded CRM segments target the right subset with preferred contact emails.
    const segments = await alice.crm.listSegments(org);
    expect(segments.map((s) => s.name)).toContain("Corso Base 2026 → Offerta Perfezionamento");
    const baseSeg = segments.find((s) => s.name.includes("Corso Base 2026"));
    expect(baseSeg).toBeDefined();
    if (baseSeg) {
      const preview = await alice.crm.previewSegment({
        ...org,
        matchMode: baseSeg.matchMode,
        rules: baseSeg.rules as never,
      });
      expect(preview.rows.map((r) => r.displayName)).toContain("Anna Monti");
      expect(preview.rows.map((r) => r.displayName)).not.toContain("Martina Grassi");
    }

    // Live open instructor position: €100 payable (2 autumn outings) vs €75 receivable (discounted rental).
    const statement = await alice.bookkeeping.partyStatement({ ...org, partyId: chiaraPartyId });
    expect(statement.instructor).not.toBeNull();
    expect(statement.summary).toMatchObject({
      receivableDueCents: 7500,
      payableDueCents: 10_000,
      nettableInstructorCents: 7500,
      netPositionCents: -2500,
    });

    // Cursor pagination walks Chiara's full 3-year operation history with zero duplicates.
    const seen = new Set<string>();
    const years = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const page = await alice.bookkeeping.listOperations({
        ...org,
        partyId: chiaraPartyId,
        limit: 15,
        ...(cursor ? { cursor } : {}),
      });
      for (const op of page) {
        expect(seen.has(op.id)).toBe(false);
        seen.add(op.id);
        years.add(op.occurredOn.slice(0, 4));
      }
      if (page.length < 15) break;
      const last = page.at(-1);
      cursor = last ? `${last.occurredOn}~${last.id}` : undefined;
    }
    expect(seen.size).toBeGreaterThan(30);
    expect([...years].sort()).toEqual(["2024", "2025", "2026"]);
  });

  test("double-entry invariants, tie-outs, and party balances hold across all 3 years", async () => {
    expect(await scalar("select sum(amount_cents) from bk_postings where organization_id = ?", orgId)).toBe(0);
    expect(
      await scalar("select count(*) from bk_journal_entries where organization_id = ? and status != 'posted'", orgId),
    ).toBe(0);

    for (const year of [2024, 2025, 2026]) {
      const numbers = await rows<{ entry_number: number }>(
        "select entry_number from bk_journal_entries where organization_id = ? and fiscal_year = ? order by entry_number",
        orgId,
        year,
      );
      expect(numbers.length).toBeGreaterThan(20);
      expect(numbers.map((n) => n.entry_number)).toEqual(numbers.map((_, i) => i + 1));

      const cash = await alice.bookkeeping.rendiconto({ ...org, year });
      expect(cash.tieOut.ok, `cash tieOut ${year}`).toBe(true);

      const { income, expense } = await alice.bookkeeping.books.incomeStatement({ ...org, year });
      const incomeCodes = new Set(income.lines.map((line) => line.code));
      const expenseCodes = new Set(expense.lines.map((line) => line.code));
      for (const code of ["4010", "4020", "4030", "4040", "4110"])
        expect(incomeCodes.has(code), `${year} ${code}`).toBe(true);
      for (const code of ["5010", "5030", "5040", "5050", "5060"])
        expect(expenseCodes.has(code), `${year} ${code}`).toBe(true);

      const tb = await alice.bookkeeping.books.trialBalance({ ...org, year });
      expect(tb.balanced, `trialBalance ${year}`).toBe(true);

      const bs = await alice.bookkeeping.books.balanceSheet({ ...org, year });
      expect(bs.isBalanced, `balanceSheet ${year}`).toBe(true);
    }

    // Every party's statement and directory row tie out to raw SQL sums of its postings.
    const listed = new Map(
      (await alice.directory.listParties({ ...org, includeArchived: true })).map((r) => [r.id, r.balances]),
    );
    const parties = await rows<{ id: string }>("select id from dir_parties where organization_id = ?", orgId);
    expect(listed.size).toBe(parties.length);
    for (const { id } of parties) {
      const { summary, receivables } = await alice.bookkeeping.partyStatement({ ...org, partyId: id });
      const open = receivables.openItems.reduce((total, item) => total + item.openCents, 0);
      expect(summary.receivableInstitutionalCents, id).toBe(await balanceOf(["1200"], id));
      expect(summary.receivableCommercialCents, id).toBe(await balanceOf(["1210"], id));
      expect(summary.receivableDueCents, id).toBe(open - receivables.unallocatedCreditCents);
      for (const code of ["2010", "2020", "2040"]) {
        expect(summary.payableByAccount[code], `${id} ${code}`).toBe(0 - (await balanceOf([code], id)));
      }
      expect(summary.depositsHeldCents, id).toBe(0 - (await balanceOf(["2050"], id)));
      expect(summary.netPositionCents, id).toBe(summary.receivableDueCents - summary.payableDueCents);
      expect(listed.get(id), id).toMatchObject({
        receivableDueCents: summary.receivableDueCents,
        payableDueCents: summary.payableDueCents,
        depositsHeldCents: summary.depositsHeldCents,
        netPositionCents: summary.netPositionCents,
      });
    }
  });

  test("L. 398/1991 VAT register, accountant exports, and closed-period enforcement work", async () => {
    const iva = await alice.bookkeeping.registroIvaMinori({ ...org, year: 2026 });
    expect(iva.ytdCommercialTotalCents).toBeGreaterThan(0);
    expect(iva.iresForfaitBaseCents).toBeGreaterThan(0);
    expect(iva.ceilingExceeded).toBe(false);

    const xlsx = await alice.bookkeeping.exports.xlsx({ ...org, year: 2026 });
    const workbook = readXlsx(new Uint8Array(await xlsx.body.arrayBuffer()));
    expect(workbook.sheets.length).toBeGreaterThanOrEqual(6);

    const beancount = await alice.bookkeeping.exports.beancount({ ...org, year: 2026 });
    const text = await beancount.body.text();
    expect(text).toContain('option "operating_currency" "EUR"');
    expect(checkBeancount(text)).toEqual([]);

    // Closed period guard rejects backdated operations in 2025.
    await expect(
      alice.bookkeeping.submitOperation({
        ...org,
        recipeId: "expense",
        idempotencyKey: key(),
        input: {
          date: "2025-06-01",
          expenseAccountCode: "5050",
          amountCents: 1000,
          fiscalNature: "institutional",
          paidNow: true,
          paymentMethod: "cash",
          notes: "Tentativo in anno chiuso",
        },
      }),
    ).rejects.toMatchObject({ code: "PERIOD_CLOSED", status: 409 });
  });

  test("seeds its own organization and nothing else; seeding again gives every login the new password", async () => {
    expect(await rows("select slug from organization")).toEqual([{ slug: DEMO_ORG.slug }]);
    expect(await scalar("select count(*) from user")).toBe(DEMO_ORG.users.length);

    await seedRealisticDemo({ db: createDb(env.DB), storage: createBucketStorage(), password: "a-private-password" });
    for (const { email } of DEMO_ORG.users) {
      await expect(sessionCookie(email), email).rejects.toMatchObject({ status: "UNAUTHORIZED" });
      expect(await sessionCookie(email, "a-private-password"), email).not.toBe("");
    }
    await seedRealisticDemo({ db: createDb(env.DB), storage: createBucketStorage() });
  });

  // Last: it removes what the tests above read.
  test("the owner deletes the organization: every row and file goes, other organizations keep theirs", async () => {
    const storage = createBucketStorage();
    await seed(createDb(env.DB));
    await storage.put("org/org_acme/keep.pdf", "acme");
    expect((await storage.list(`org/${orgId}/`)).keys).not.toEqual([]);

    const tables = (
      await rows<{ name: string }>(
        `select t.name from sqlite_master t join pragma_table_info(t.name) c
         where t.type = 'table' and c.name = 'organization_id' order by t.name`,
      )
    ).map((row) => row.name);
    expect(tables).toEqual(expect.arrayContaining(["member", "bk_postings", "mem_medical_certificates"]));
    const counts = async (id: string) =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (table) => [
            table,
            await scalar(`select count(*) from "${table}" where organization_id = ?`, id),
          ]),
        ),
      );
    const before = await counts(orgId);
    const acme = await counts("org_acme");
    const deleteAs = async (email: string) =>
      createAppContext(new Headers()).auth.api.deleteOrganization({
        body: { organizationId: orgId },
        headers: new Headers({ cookie: await sessionCookie(email) }),
      });

    await expect(deleteAs("sara@example.com")).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await counts(orgId)).toEqual(before);

    await deleteAs("alice@example.com");
    expect(await scalar("select count(*) from organization where id = ?", orgId)).toBe(0);
    expect(await counts(orgId)).toEqual(Object.fromEntries(tables.map((table) => [table, 0])));
    expect((await storage.list(`org/${orgId}/`)).keys).toEqual([]);

    expect(await counts("org_acme")).toEqual(acme);
    expect((await storage.list("org/org_acme/")).keys).toEqual(["org/org_acme/keep.pdf"]);
  });
});
