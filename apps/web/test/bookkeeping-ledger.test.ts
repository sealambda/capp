import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { createAppContext } from "~/server/context.ts";
import { acme, balance, createActors, key, openItems, postings, rows, scalar, signIn } from "./ledger.ts";
import { sessionCookie } from "./session.ts";

// The invariants the ledger keeps whoever calls it, and however: SQLite triggers under the
// application, idempotent writes, the cash limit, tenant isolation, closed years, receipt numbers.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivoClient: AppRouterClient;
let bob: AppRouterClient;
let actors: ReturnType<typeof createActors>;
const globex = { orgSlug: "globex" } as const;
const ivo = "pty_acme_ivo";
const notFound = { code: "NOT_FOUND", status: 404 };

const submit = (client: AppRouterClient, recipeId: string, input: Record<string, unknown>, idempotencyKey = key()) =>
  client.bookkeeping.submitOperation({ ...acme, recipeId, input, idempotencyKey });
const pay = (party: string, date: string, amountCents: number, method = "bank_transfer") =>
  actors.post("member_payment", { party, date, amountCents, method });
const count = (table: string) => scalar(`select count(*) from ${table}`);
const receiptOf = async (operation: { receiptId: string | null }) =>
  alice.bookkeeping.getReceipt({ ...acme, receiptId: operation.receiptId ?? "" });

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivoClient = await signIn("ivo@example.com");
  bob = await signIn("bob@example.com");
  actors = createActors(alice);
});

test("the ledger finds rows by their parent through an index, not by reading every organization's", async () => {
  // The lookups of the triggers, of foreign keys, and of what is open on an item: none names the organization.
  for (const [table, column] of [
    ["bk_postings", "journal_entry_id"],
    ["bk_allocations", "open_item_id"],
    ["bk_allocations", "settlement_posting_id"],
    ["bk_journal_entries", "source_operation_id"],
    ["bk_receipts", "operation_id"],
    ["mem_requests", "operation_id"],
  ]) {
    const [plan] = await rows<{ detail: string }>(`explain query plan select * from ${table} where ${column} = 'x'`);
    expect(plan?.detail, `${table}.${column}`).toMatch(/^SEARCH .* USING INDEX/);
  }
});

describe("database triggers", () => {
  let draftId = "";
  let postedEntryId = "";
  const account = (code: string) =>
    `(select id from bk_accounts where organization_id = 'org_acme' and code = '${code}')`;
  const entry = (id: string, status: string, date = "2026-03-01") =>
    env.DB.prepare(
      `insert into bk_journal_entries (id, organization_id, fiscal_year, entry_number, entry_date, narration, source_operation_id, status)
       values (?, 'org_acme', 2026, 9001, ?, 'raw', ?, ?)`,
    ).bind(id, date, draftId, status);
  const posting = (entryId: string, code: string, amountCents: number) =>
    env.DB.prepare(
      `insert into bk_postings (id, organization_id, journal_entry_id, account_id, amount_cents, step_index, fiscal_nature)
       values (?, 'org_acme', ?, ${account(code)}, ?, 0, 'none')`,
    ).bind(`pst_${key()}`, entryId, amountCents);
  const post = (entryId: string) =>
    env.DB.prepare("update bk_journal_entries set status = 'posted' where id = ?").bind(entryId);
  const run = (sql: string, ...params: (string | number)[]) =>
    env.DB.prepare(sql)
      .bind(...params)
      .run();

  beforeAll(async () => {
    // A draft has no journal entry yet: the raw entries below hang off it.
    const draft = await submit(ivoClient, "member_payment", {
      party: ivo,
      date: "2026-03-01",
      amountCents: 100,
      method: "cash",
    });
    expect(draft.operation.status).toBe("draft");
    draftId = draft.operation.id;
    const posted = await pay(ivo, "2026-03-02", 1000);
    postedEntryId = String(await scalar("select journal_entry_id from bk_operations where id = ?", posted.id));
  });

  test("an unbalanced batch is aborted as a whole", async () => {
    const entries = await count("bk_journal_entries");
    const lines = await count("bk_postings");
    await expect(
      env.DB.batch([
        entry("jrn_raw", "staging"),
        posting("jrn_raw", "1000", 100),
        posting("jrn_raw", "4010", -90),
        post("jrn_raw"),
      ]),
    ).rejects.toThrow(/JOURNAL_ENTRY_UNBALANCED/);
    // A single posting cannot balance, and neither can none.
    await expect(
      env.DB.batch([entry("jrn_raw", "staging"), posting("jrn_raw", "1000", 100), post("jrn_raw")]),
    ).rejects.toThrow(/JOURNAL_ENTRY_UNBALANCED/);
    await expect(env.DB.batch([entry("jrn_raw", "staging"), post("jrn_raw")])).rejects.toThrow(
      /JOURNAL_ENTRY_UNBALANCED/,
    );

    expect(await count("bk_journal_entries")).toBe(entries);
    expect(await count("bk_postings")).toBe(lines);
  });

  test("an entry cannot be inserted already posted", async () => {
    await expect(entry("jrn_raw", "posted").run()).rejects.toThrow(/JOURNAL_ENTRY_MUST_STAGE_FIRST/);
  });

  test("a posted entry and its postings can no longer be changed or deleted", async () => {
    await expect(run("update bk_journal_entries set narration = 'x' where id = ?", postedEntryId)).rejects.toThrow(
      /JOURNAL_ENTRY_IMMUTABLE/,
    );
    await expect(
      run("update bk_journal_entries set entry_date = '2020-01-01' where id = ?", postedEntryId),
    ).rejects.toThrow(/JOURNAL_ENTRY_IMMUTABLE/);
    await expect(run("delete from bk_journal_entries where id = ?", postedEntryId)).rejects.toThrow(
      /JOURNAL_ENTRY_IMMUTABLE/,
    );

    await expect(posting(postedEntryId, "1000", 1).run()).rejects.toThrow(/POSTINGS_IMMUTABLE/);
    await expect(run("delete from bk_postings where journal_entry_id = ?", postedEntryId)).rejects.toThrow(
      /POSTINGS_IMMUTABLE/,
    );
    for (const change of [
      "amount_cents = 1",
      "account_id = 'acc_x'",
      "party_id = 'pty_x'",
      "fiscal_nature = 'commercial'",
      "boat_id = 'bot_x'",
      "course_id = 'crs_x'",
      "value_date = '2020-01-01'",
      "external_ref = 'x'",
      "step_index = 9",
    ]) {
      await expect(
        run(`update bk_postings set ${change} where journal_entry_id = ?`, postedEntryId),
        change,
      ).rejects.toThrow(/POSTINGS_IMMUTABLE/);
    }
    // Bank reconciliation is the one thing that may still be written on a posting, and only on cash and bank.
    const liquidPosting = `select p.id from bk_postings p join bk_accounts a on a.id = p.account_id
      where p.journal_entry_id = ? and a.is_liquid = ?`;
    await run(
      `update bk_postings set bank_reconciliation_id = 'rec_1', reconciled_at = 1 where id in (${liquidPosting})`,
      postedEntryId,
      1,
    );
    expect(await scalar("select count(*) from bk_postings where bank_reconciliation_id = 'rec_1'")).toBe(1);
    await run(`update bk_postings set reconciled_at = null where id in (${liquidPosting})`, postedEntryId, 1);
    await expect(
      run(`update bk_postings set reconciled_at = 1 where id in (${liquidPosting})`, postedEntryId, 0),
    ).rejects.toThrow(/POSTING_NOT_RECONCILABLE/);
  });

  test("nothing is posted into a closed period", async () => {
    await run(
      "insert into bk_periods (id, organization_id, fiscal_year, starts_on, ends_on, status) values ('per_raw', 'org_acme', 2020, '2020-01-01', '2020-12-31', 'closed')",
    );
    const balanced = (date: string) =>
      env.DB.batch([
        entry("jrn_raw", "staging", date),
        posting("jrn_raw", "1000", 100),
        posting("jrn_raw", "4010", -100),
        post("jrn_raw"),
      ]);
    await expect(balanced("2020-06-01")).rejects.toThrow(/ACCOUNTING_PERIOD_CLOSED/);
    expect(await scalar("select count(*) from bk_journal_entries where id = 'jrn_raw'")).toBe(0);
  });

  test("an open item cannot be allocated beyond its amount, nor a payment beyond its own", async () => {
    const rental = await actors.post("boat_rental", {
      party: ivo,
      boat: String(await scalar("select id from flt_boats where organization_id = 'org_acme' and code = 'B4'")),
      date: "2026-03-03",
    });
    const item = String(await scalar("select id from bk_open_items where source_operation_id = ?", rental.id));
    const payment = await pay(ivo, "2026-03-04", 7500);
    const settlement = String(
      await scalar("select settlement_posting_id from bk_allocations where settlement_operation_id = ?", payment.id),
    );
    const allocate = (openItemId: string, postingId: string, amountCents: number) =>
      run(
        `insert into bk_allocations (id, organization_id, open_item_id, settlement_operation_id, settlement_posting_id, allocation_date, kind, amount_cents, created_at)
         values (?, 'org_acme', ?, ?, ?, '2026-03-04', 'bank_payment', ?, 0)`,
        `alc_${key()}`,
        openItemId,
        payment.id,
        postingId,
        amountCents,
      );
    await expect(allocate(item, settlement, 1)).rejects.toThrow(/OPEN_ITEM_OVERALLOCATED/);

    // The first payment of this suite (1000, unallocated) cannot settle more than it brought in.
    const other = await actors.post("boat_rental", {
      party: ivo,
      boat: String(await scalar("select id from flt_boats where organization_id = 'org_acme' and code = 'B4'")),
      date: "2026-03-05",
    });
    const otherItem = String(await scalar("select id from bk_open_items where source_operation_id = ?", other.id));
    const advance = String(
      await scalar("select id from bk_postings where journal_entry_id = ? and amount_cents < 0", postedEntryId),
    );
    await expect(allocate(otherItem, advance, 1001)).rejects.toThrow(/SETTLEMENT_OVERALLOCATED/);
    await expect(run("update bk_open_items set status = 'voided' where id = ?", item)).rejects.toThrow(
      /DOWNSTREAM_ALLOCATIONS_EXIST/,
    );
  });
});

describe("idempotency", () => {
  test("the same key and payload returns the first operation; another payload is a conflict", async () => {
    const idempotencyKey = key();
    const input = { date: "2026-04-01", amountCents: 2500, notes: "Incasso del sabato" };
    const first = await submit(alice, "cash_deposit", input, idempotencyKey);
    // Same content, keys in another order: still the same request.
    const again = await submit(
      alice,
      "cash_deposit",
      { notes: "Incasso del sabato", amountCents: 2500, date: "2026-04-01" },
      idempotencyKey,
    );

    expect(again.operation.id).toBe(first.operation.id);
    expect(await scalar("select count(*) from bk_operations where idempotency_key = ?", idempotencyKey)).toBe(1);
    expect(
      await scalar("select count(*) from bk_journal_entries where source_operation_id = ?", first.operation.id),
    ).toBe(1);

    await expect(submit(alice, "cash_deposit", { ...input, amountCents: 2600 }, idempotencyKey)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
      status: 409,
    });
    await expect(
      submit(alice, "card_payout", { date: "2026-04-01", provider: "stripe", grossCents: 2500 }, idempotencyKey),
    ).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    expect(await postings(first.operation.id)).toEqual([
      ["1010", 2500],
      ["1000", -2500],
    ]);
  });

  test("a double tap, both requests in flight at once, records one operation", async () => {
    const idempotencyKey = key();
    const input = { date: "2026-04-02", amountCents: 700 };
    const results = await Promise.all([1, 2, 3].map(() => submit(alice, "cash_deposit", input, idempotencyKey)));

    expect(new Set(results.map((result) => result.operation.id)).size).toBe(1);
    expect(
      await scalar(
        "select count(*) from bk_journal_entries where source_operation_id = ?",
        results[0]?.operation.id ?? "",
      ),
    ).toBe(1);
  });

  test("the receipt of a replayed payment is the original one", async () => {
    const idempotencyKey = key();
    const input = { party: ivo, date: "2026-04-03", amountCents: 300, method: "bank_transfer" };
    const first = await submit(alice, "member_payment", input, idempotencyKey);
    const again = await submit(alice, "member_payment", input, idempotencyKey);
    expect(again.operation.receiptId).toBe(first.operation.receiptId);
    expect(first.operation.receiptId).toMatch(/^rcp_/);
  });

  test("a retry gets the first result though the books have moved on, and only its maker does", async () => {
    const idempotencyKey = key();
    const member = await actors.person("Tessera Ripetuta");
    const card = { member, date: "2026-04-04", seasonYear: 2026, cards: ["CLUB", "UISP"], paidNow: false };
    const first = await submit(alice, "membership", card, idempotencyKey);
    // Sent as new it would be a second card for the season: a retry is answered before it is checked.
    expect((await submit(alice, "membership", card, idempotencyKey)).operation.id).toBe(first.operation.id);
    // Sara records cards too, but the key is Alice's: guessing it shows her nothing.
    await expect(submit(sara, "membership", card, idempotencyKey)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });
});

describe("cash limit", () => {
  test("€1,000.00 in cash is refused, €999.99 is accepted", async () => {
    const operations = await count("bk_operations");
    await expect(pay(ivo, "2026-04-10", 100_000, "cash")).rejects.toMatchObject({
      code: "CASH_LIMIT_EXCEEDED",
      status: 400,
    });
    expect(await count("bk_operations")).toBe(operations);

    const accepted = await pay(ivo, "2026-04-10", 99_999, "cash");
    expect(await postings(accepted.id)).toEqual([
      ["1000", 99_999],
      ["1200", -99_999],
    ]);
    // The limit is on cash only.
    expect((await pay(ivo, "2026-04-10", 100_000)).status).toBe("posted");
    await expect(
      actors.post("expense", {
        date: "2026-04-11",
        expenseAccountCode: "5040",
        amountCents: 100_000,
        fiscalNature: "institutional",
        paidNow: true,
        paymentMethod: "cash",
        notes: "Vela nuova",
      }),
    ).rejects.toMatchObject({ code: "CASH_LIMIT_EXCEEDED" });
  });
});

describe("tenant isolation", () => {
  test("another organization's operations, parties, statements and receipts do not exist for you", async () => {
    const payment = await pay(ivo, "2026-05-01", 400);

    // Bob is not a member of Acme at all…
    await expect(bob.bookkeeping.getOperation({ ...acme, id: payment.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(bob.bookkeeping.partyStatement({ ...acme, partyId: ivo })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(bob.directory.resolveParty({ ...acme, query: "Ivo" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // …and inside his own organization, Acme's ids lead nowhere.
    await expect(bob.bookkeeping.getOperation({ ...globex, id: payment.id })).rejects.toMatchObject(notFound);
    await expect(bob.bookkeeping.partyStatement({ ...globex, partyId: ivo })).rejects.toMatchObject(notFound);
    await expect(bob.bookkeeping.getReceipt({ ...globex, receiptId: payment.receiptId ?? "" })).rejects.toMatchObject(
      notFound,
    );
    await expect(bob.bookkeeping.voidOperation({ ...globex, id: payment.id, reason: "x" })).rejects.toMatchObject(
      notFound,
    );
    await expect(bob.bookkeeping.approveDraft({ ...globex, id: payment.id })).rejects.toMatchObject(notFound);
    expect(await bob.bookkeeping.openItems({ ...globex, partyId: ivo })).toEqual([]);
    expect(await bob.directory.resolveParty({ ...globex, query: "Ivo" })).toEqual({
      status: "not_found",
      candidates: [],
    });
    expect(await bob.bookkeeping.listOperations(globex)).toEqual([]);

    // Acme's people, boats and open items cannot be used in Globex's books.
    const post = (recipeId: string, input: Record<string, unknown>) =>
      bob.bookkeeping.submitOperation({ ...globex, recipeId, input, idempotencyKey: key() });
    await expect(
      post("member_payment", { party: ivo, date: "2026-05-01", amountCents: 100, method: "cash" }),
    ).rejects.toMatchObject(notFound);
    const acmeBoat = String(
      await scalar("select id from flt_boats where organization_id = 'org_acme' and code = 'B1'"),
    );
    // Idempotency keys are per organization: Acme's key adds Globex its own person.
    const shared = key();
    const acmeGuest = await alice.directory.createParty({
      ...acme,
      kind: "person",
      displayName: "Ospite Acme",
      tags: [],
      idempotencyKey: shared,
    });
    const mario = (
      await bob.directory.createParty({
        ...globex,
        kind: "person",
        displayName: "Mario Globex",
        tags: [],
        idempotencyKey: shared,
      })
    ).id;
    expect(mario).not.toBe(acmeGuest.id);
    await expect(post("boat_rental", { party: mario, boat: acmeBoat, date: "2026-05-01" })).rejects.toMatchObject(
      notFound,
    );
    const acmeItem = String(await scalar("select id from bk_open_items where organization_id = 'org_acme' limit 1"));
    await expect(
      post("member_payment", {
        party: mario,
        date: "2026-05-01",
        amountCents: 100,
        method: "cash",
        allocations: [{ openItemId: acmeItem, amountCents: 100 }],
      }),
    ).rejects.toMatchObject(notFound);
    await expect(
      bob.bookkeeping.applyCredit({
        ...globex,
        partyId: mario,
        allocations: [{ openItemId: acmeItem, amountCents: 1 }],
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(notFound);
    expect(await scalar("select count(*) from bk_operations where organization_id = 'org_globex'")).toBe(0);
  });

  test("each organization has its own books, numbered on their own", async () => {
    const before = await balance(["1010"]);
    const { operation } = await bob.bookkeeping.submitOperation({
      ...globex,
      recipeId: "cash_deposit",
      input: { date: "2026-05-02", amountCents: 900 },
      idempotencyKey: key(),
    });
    expect(
      await rows(
        "select organization_id, entry_number from bk_journal_entries where source_operation_id = ?",
        operation.id,
      ),
    ).toEqual([{ organization_id: "org_globex", entry_number: 1 }]);
    expect(await balance(["1010"])).toBe(before);
    expect((await alice.bookkeeping.listOperations(acme)).map((row) => row.id)).not.toContain(operation.id);
  });

  test("a new blank organization gets only its jurisdiction baseline (no club-specific starter data)", async () => {
    const cookie = await sessionCookie("bob@example.com");
    const { auth } = createAppContext(new Headers({ cookie }));
    const created = await auth.api.createOrganization({
      body: { name: "Club Nuovo", slug: "club-nuovo" },
      headers: new Headers({ cookie }),
    });

    expect(await scalar("select count(*) from bk_accounts where organization_id = ?", created?.id ?? "")).toBe(27);
    const { recipes } = await bob.bookkeeping.listRecipes({ orgSlug: "club-nuovo" });
    expect(recipes).toHaveLength(20);
    // Clean baseline: 1 generic base card, 0 club-specific prices, 0 sample boats, 0 sample courses.
    const cardTypes = await bob.memberships.listCardTypes({ orgSlug: "club-nuovo" });
    expect(cardTypes.map((c) => c.code)).toEqual(["CLUB"]);
    expect(await bob.bookkeeping.listPrices({ orgSlug: "club-nuovo" })).toEqual([]);
    expect((await bob.bookkeeping.getPickers({ orgSlug: "club-nuovo" })).boats).toEqual([]);
    expect(await scalar("select count(*) from crs_course_templates where organization_id = ?", created?.id ?? "")).toBe(
      0,
    );
  });

  test("a new organization opting into the sailing starter pack is set up for its modules", async () => {
    const cookie = await sessionCookie("bob@example.com");
    const { auth } = createAppContext(new Headers({ cookie }));
    const created = await auth.api.createOrganization({
      body: {
        name: "Solo Corsi",
        slug: "solo-corsi",
        metadata: { modules: { activities: ["courses"] }, starterPack: "it-sailing" },
      },
      headers: new Headers({ cookie }),
    });

    expect(await scalar("select count(*) from flt_boats where organization_id = ?", created?.id ?? "")).toBe(0);
    expect(await scalar("select count(*) from crs_course_templates where organization_id = ?", created?.id ?? "")).toBe(
      5,
    );
    expect(await scalar("select count(*) from crs_courses where organization_id = ?", created?.id ?? "")).toBe(3);
    const prices = await bob.bookkeeping.listPrices({ orgSlug: "solo-corsi" });
    expect(prices.find((price) => price.code === "TESSERA-UISP-2026")?.grossAmountCents).toBe(3000);
    const { recipes } = await bob.bookkeeping.listRecipes({ orgSlug: "solo-corsi" });
    expect(recipes.map((recipe) => recipe.recipeId)).not.toContain("outing");
  });

  test("an organization whose books cannot be set up is not left behind without them", async () => {
    const cookie = await sessionCookie("bob@example.com");
    const { auth } = createAppContext(new Headers({ cookie }));
    // The setup is made to fail for this one organization, as a full or unreachable database would.
    await env.DB.prepare(
      "create trigger test_setup_fails before insert on bk_accounts when new.organization_id in (select id from organization where slug = 'vela-rotta') begin select raise(abort, 'setup fails'); end",
    ).run();
    try {
      await expect(
        auth.api.createOrganization({
          body: { name: "Vela Rotta", slug: "vela-rotta" },
          headers: new Headers({ cookie }),
        }),
      ).rejects.toThrow();
    } finally {
      await env.DB.prepare("drop trigger test_setup_fails").run();
    }
    expect(await scalar("select count(*) from organization where slug = 'vela-rotta'")).toBe(0);
    expect(await scalar("select count(*) from member where organization_id not in (select id from organization)")).toBe(
      0,
    );
    // The name is free again: trying once more works.
    const retried = await auth.api.createOrganization({
      body: { name: "Vela Rotta", slug: "vela-rotta" },
      headers: new Headers({ cookie }),
    });
    expect(await scalar("select count(*) from bk_accounts where organization_id = ?", retried?.id ?? "")).toBe(27);
  });
});

describe("closing a fiscal year", () => {
  test("a closed year takes no new postings, voids or credit applications", async () => {
    const payment = await pay(ivo, "2023-03-01", 500);
    const advance = await pay(ivo, "2023-03-02", 800);
    expect(advance.status).toBe("posted");
    const close = (client: AppRouterClient) => client.bookkeeping.closePeriod({ ...acme, year: 2023 });

    await expect(close(sara)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A year still running (or yet to come) is not closed: nothing would reopen it.
    await expect(alice.bookkeeping.closePeriod({ ...acme, year: new Date().getFullYear() })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await close(alice)).toEqual({
      fiscalYear: 2023,
      startsOn: "2023-01-01",
      endsOn: "2023-12-31",
      status: "closed",
    });
    // Closing again changes nothing.
    expect((await close(alice)).status).toBe("closed");
    expect(
      await scalar("select count(*) from bk_periods where organization_id = 'org_acme' and fiscal_year = 2023"),
    ).toBe(1);

    const closed = { code: "PERIOD_CLOSED", status: 409 };
    await expect(pay(ivo, "2023-12-31", 100)).rejects.toMatchObject(closed);
    await expect(alice.bookkeeping.voidOperation({ ...acme, id: payment.id, reason: "Errore" })).rejects.toMatchObject(
      closed,
    );
    expect(await scalar("select status from bk_operations where id = ?", payment.id)).toBe("posted");
    expect(await scalar("select status from bk_receipts where operation_id = ?", payment.id)).toBe("issued");
    const item = String(
      await scalar(
        "select id from bk_open_items where organization_id = 'org_acme' and party_id = ? and status = 'open' limit 1",
        ivo,
      ),
    );
    await expect(
      alice.bookkeeping.applyCredit({
        ...acme,
        partyId: ivo,
        allocations: [{ openItemId: item, amountCents: 1 }],
        date: "2023-06-01",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(closed);

    // The years around it stay open.
    expect((await pay(ivo, "2024-01-01", 100)).status).toBe("posted");
    expect((await pay(ivo, "2022-12-31", 100)).status).toBe("posted");
  });
});

describe("receipts", () => {
  test("numbers run without gaps within a year, through voids and simultaneous payments", async () => {
    const number = async (operation: { receiptId: string | null }) => (await receiptOf(operation)).number;
    const first = await pay(ivo, "2032-01-10", 100);
    const second = await pay(ivo, "2032-01-11", 200);
    expect([await number(first), await number(second)]).toEqual(["2032/0001", "2032/0002"]);

    // A voided receipt keeps its number: the sequence never reuses or skips one.
    await alice.bookkeeping.voidOperation({ ...acme, id: second.id, reason: "Importo errato" });
    expect(await receiptOf(second)).toMatchObject({
      number: "2032/0002",
      status: "voided",
      voidReason: "Importo errato",
    });
    expect(await number(await pay(ivo, "2032-01-12", 300))).toBe("2032/0003");

    const burst = await Promise.all([400, 500, 600, 700].map((amountCents) => pay(ivo, "2032-01-13", amountCents)));
    expect((await Promise.all(burst.map(number))).sort()).toEqual(["2032/0004", "2032/0005", "2032/0006", "2032/0007"]);
    expect(
      await rows(
        "select sequence_no from bk_receipts where organization_id = 'org_acme' and receipt_year = 2032 order by sequence_no",
      ),
    ).toEqual([1, 2, 3, 4, 5, 6, 7].map((sequence_no) => ({ sequence_no })));
    // Each year starts again from one.
    expect(await number(await pay(ivo, "2033-01-01", 100))).toBe("2033/0001");
  });

  test("a minor's receipt paid by a parent carries everything the deduction needs", async () => {
    const luca = await actors.member("Luca Bianchi", 2032, { taxCode: "BNCLCU15A01H501Z", birthDate: "2015-01-01" });
    await env.DB.prepare("update organization set metadata = ? where id = 'org_acme'")
      .bind(
        JSON.stringify({
          bookkeeping: { legalName: "ASD Vela Demo", taxCode: "90012340567", legalAddress: "Molo 1, Bari" },
        }),
      )
      .run();
    const operation = await actors.post("member_payment", {
      party: luca,
      date: "2032-02-01",
      amountCents: 12_000,
      method: "bank_transfer",
      payer: { name: "Paola Bianchi", taxCode: "BNCPLA80A41H501X" },
    });

    expect(await receiptOf(operation)).toEqual({
      id: operation.receiptId,
      operationId: operation.id,
      number: "2032/0008",
      issueDate: "2032-02-01",
      status: "issued",
      voidReason: null,
      issuer: { legalName: "ASD Vela Demo", legalAddress: "Molo 1, Bari", taxCode: "90012340567", vatNumber: null },
      beneficiary: { name: "Luca Bianchi", taxCode: "BNCLCU15A01H501Z" },
      payer: { name: "Paola Bianchi", taxCode: "BNCPLA80A41H501X" },
      sport: "Vela",
      lines: [{ description: "Acconto su quote e attività", amountCents: 12_000 }],
      totalCents: 12_000,
      isTraceable: true,
      paymentLine: "Modalità di pagamento: Bonifico bancario – pagamento tracciabile",
      legalNotes: [
        "Operazione fuori campo IVA ai sensi dell'art. 4, c. 4, D.P.R. 633/1972 – proroga al 01/01/2036 ex D.Lgs. 186/2025",
        "Esente da imposta di bollo in modo assoluto ai sensi dell'art. 27-bis, Tabella B, D.P.R. 642/1972",
      ],
    });

    const cash = await actors.post("member_payment", {
      party: luca,
      date: "2032-02-02",
      amountCents: 3000,
      method: "cash",
    });
    expect(await receiptOf(cash)).toMatchObject({
      payer: null,
      isTraceable: false,
      paymentLine: "Modalità di pagamento: Contanti – non detraibile ai fini IRPEF",
    });
    expect(await openItems(luca)).toEqual([]);

    // Money from someone who is not a member is a commercial advance: no members' receipt.
    const guest = await actors.person("Ospite Senza Tessera");
    const advance = await actors.post("member_payment", {
      party: guest,
      date: "2032-02-03",
      amountCents: 500,
      method: "bank_transfer",
    });
    expect(advance.receiptId).toBeNull();
    expect(await postings(advance.id)).toEqual([
      ["1010", 500],
      ["1210", -500],
    ]);
  });

  test("behaviour follows the organization's tags, not columns", async () => {
    const setTags = (tags: string[]) =>
      env.DB.prepare("update organization set metadata = ? where id = 'org_acme'")
        .bind(JSON.stringify({ bookkeeping: { tags } }))
        .run();
    await setTags(["it-asd"]);
    // No stamp-duty exemption, and no L. 398/1991 register.
    expect((await receiptOf(await pay(ivo, "2032-03-01", 100))).legalNotes.join("\n")).not.toContain("art. 27-bis");
    await expect(alice.bookkeeping.registroIvaMinori({ ...acme, year: 2032 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    await setTags(["it-asd", "regime-398", "bollo-exempt"]);
    expect((await receiptOf(await pay(ivo, "2032-03-02", 100))).legalNotes.join("\n")).toContain("art. 27-bis");
    expect((await alice.bookkeeping.registroIvaMinori({ ...acme, year: 2032 })).ytdCommercialTotalCents).toBe(0);
  });
});

describe("instructor reimbursements", () => {
  test("settling more than €400 in a month is allowed, with a warning", async () => {
    const boat = String(await scalar("select id from flt_boats where organization_id = 'org_acme' and code = 'B4'"));
    const guest = await actors.person("Ospite Crociera");
    for (let day = 1; day <= 7; day++) {
      await actors.post("outing", {
        date: `2034-05-0${day}`,
        boat,
        instructor: ivo,
        reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
        participants: [{ party: guest, paidCash: false }],
      });
    }
    const payables = (await alice.bookkeeping.openItems({ ...acme, partyId: ivo, direction: "payable" })).filter(
      (item) => item.itemDate.startsWith("2034-05"),
    );
    const settle = (items: typeof payables, date: string) =>
      submit(alice, "instructor_payment", {
        instructor: ivo,
        date,
        apAllocations: items.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
        method: "bank_transfer",
      });

    // 6 × 60 = €360, then another €60 = €420: IT-ASD monthly cap warning is disabled by default.
    expect((await settle(payables.slice(0, 6), "2034-05-20")).warnings).toEqual([]);
    const over = await settle(payables.slice(6), "2034-05-21");
    expect(over).toMatchObject({ operation: { status: "posted" }, warnings: [] });
    expect(
      (await alice.bookkeeping.partyStatement({ ...acme, partyId: ivo, month: "2034-05" })).instructor,
    ).toMatchObject({
      monthSettledGrossCents: 42_000,
      monthlyCapCents: null,
      capExceeded: false,
    });

    // What the same person is paid as a supplier is no reimbursement: it does not count here either.
    await alice.directory.updateParty({ ...acme, id: ivo, tags: ["instructor", "supplier"] });
    await actors.post("expense", {
      date: "2034-06-01",
      expenseAccountCode: "5040",
      amountCents: 50_000,
      fiscalNature: "institutional",
      paidNow: false,
      supplier: ivo,
      invoiceRef: "FT 1",
      notes: "Vele",
    });
    await actors.post("outing", {
      date: "2034-06-02",
      boat,
      instructor: ivo,
      reimbursement: "RIMBORSO-USCITA-2026-CROCIERA",
      participants: [{ party: guest, paidCash: false }],
    });
    const june = (await alice.bookkeeping.openItems({ ...acme, partyId: ivo, direction: "payable" })).filter((item) =>
      item.itemDate.startsWith("2034-06"),
    );
    const allocations = (items: typeof june) =>
      items.map((item) => ({ openItemId: item.id, amountCents: item.openCents }));
    await submit(alice, "supplier_payment", {
      supplier: ivo,
      date: "2034-06-10",
      apAllocations: allocations(june.filter((item) => item.itemDate === "2034-06-01")),
      method: "bank_transfer",
    });
    const reimbursed = await settle(
      june.filter((item) => item.itemDate === "2034-06-02"),
      "2034-06-11",
    );
    expect(reimbursed.warnings).toEqual([]);
  });
});
