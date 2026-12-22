import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { acme, createActors, key, postings, scalar, signIn } from "./ledger.ts";

// Who may do what: the treasurer (owner), the secretary (admin), instructors (member), the
// auditor — and AI agents, which only ever leave drafts for a person to approve.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivoClient: AppRouterClient;
let auditor: AppRouterClient;
let actors: ReturnType<typeof createActors>;
const ivo = "pty_acme_ivo";
let nina = "";
let anna = "";
let b1 = "";
const forbidden = { code: "FORBIDDEN", status: 403 };
const day = (offsetDays = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date(Date.now() + offsetDays * 86_400_000));

const submit = (client: AppRouterClient, recipeId: string, input: Record<string, unknown>) =>
  client.bookkeeping.submitOperation({ ...acme, recipeId, input, idempotencyKey: key() });
const outing = (instructor: string, date = "2026-06-10", participant: Record<string, unknown> = {}) => ({
  date,
  boat: b1,
  instructor,
  reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
  participants: [{ party: anna, paidCash: false, ...participant }],
});
const expense = {
  date: "2026-06-10",
  expenseAccountCode: "5040",
  amountCents: 4000,
  fiscalNature: "institutional",
  paidNow: true,
  paymentMethod: "cash",
  notes: "Grilli",
};
const card = (member: string) => ({
  member,
  date: "2026-03-01",
  seasonYear: 2026,
  cards: ["CLUB", "UISP"],
  paidNow: false,
});
const entriesOf = (operationId: string) =>
  scalar("select count(*) from bk_journal_entries where source_operation_id = ?", operationId);
const operations = async () => Number(await scalar("select count(*) from bk_operations"));
const mutation = (id: string) => ({ ...acme, id });

beforeAll(async () => {
  await seed(createDb(env.DB));
  await env.DB.prepare(
    "insert into member (id, organization_id, user_id, role, created_at) values ('mem_acme_bob', 'org_acme', 'usr_bob', 'auditor', 0)",
  ).run();
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivoClient = await signIn("ivo@example.com");
  auditor = await signIn("bob@example.com");
  actors = createActors(alice);
  anna = await actors.member("Anna Accesso");
  nina = (
    await alice.directory.createParty({
      idempotencyKey: key(),
      ...acme,
      kind: "person",
      displayName: "Nina Istruttrice",
      tags: ["instructor"],
    })
  ).id;
  b1 = (await alice.bookkeeping.getPickers(acme)).boats.find((boat) => boat.code === "B1")?.id ?? "";
});

describe("roles", () => {
  test("each role is told what it can record", async () => {
    const access = async (client: AppRouterClient) => {
      const { recipes, cashBoxCents } = await client.bookkeeping.listRecipes(acme);
      const of = (recipeId: string) => recipes.find((recipe) => recipe.recipeId === recipeId)?.access;
      return [of("outing"), of("membership"), of("expense"), cashBoxCents === null ? "hidden" : "shown"];
    };
    expect(await access(alice)).toEqual(["post", "post", "post", "shown"]);
    expect(await access(sara)).toEqual(["post", "post", "draft", "shown"]);
    expect(await access(ivoClient)).toEqual(["post", "draft", "none", "hidden"]);
    expect(await access(auditor)).toEqual(["none", "none", "none", "hidden"]);
  });

  test("an instructor posts their own outings, drafts member operations, and nothing else", async () => {
    const own = await submit(ivoClient, "outing", outing(ivo));
    expect(own.operation).toMatchObject({ status: "posted", createdByUserId: "usr_ivo", channel: "ui" });

    // Not another instructor's outing, and not at a price of their choosing.
    await expect(submit(ivoClient, "outing", outing(nina))).rejects.toMatchObject(forbidden);
    const special = { overrideAmount: 100, overrideReason: "Amico" };
    await expect(submit(ivoClient, "outing", outing(ivo, "2026-06-11", special))).rejects.toMatchObject(forbidden);

    const draft = await submit(ivoClient, "membership", card(await actors.person("Bozza Uno")));
    expect(draft.operation.status).toBe("draft");
    expect(await entriesOf(draft.operation.id)).toBe(0);

    await expect(submit(ivoClient, "expense", expense)).rejects.toMatchObject(forbidden);
    await expect(ivoClient.bookkeeping.approveDraft(mutation(draft.operation.id))).rejects.toMatchObject(forbidden);
    await expect(ivoClient.bookkeeping.closePeriod({ ...acme, year: 2026 })).rejects.toMatchObject(forbidden);
    await expect(
      ivoClient.bookkeeping.applyCredit({
        ...acme,
        partyId: anna,
        allocations: [{ openItemId: "oit_x", amountCents: 1 }],
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject(forbidden);
  });

  test("a preview says what would be recorded, under the same rules, and records nothing", async () => {
    const before = await operations();
    const request = { ...acme, recipeId: "outing", input: outing(ivo) };
    const preview = await ivoClient.bookkeeping.previewOperation(request);
    expect(preview.summary.recipeId).toBe("outing");
    expect(preview.summaryIt).toMatch(/^Uscita del 10 giugno 2026 .*1 a bordo/);
    expect(await operations()).toBe(before);
    await expect(auditor.bookkeeping.previewOperation(request)).rejects.toMatchObject(forbidden);
  });

  test("an instructor sees their own operations and statement only", async () => {
    const treasurers = await submit(alice, "expense", expense);
    const mine = await ivoClient.bookkeeping.listOperations(acme);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((operation) => operation.createdByUserId === "usr_ivo")).toBe(true);
    await expect(ivoClient.bookkeeping.getOperation({ ...acme, id: treasurers.operation.id })).rejects.toMatchObject(
      forbidden,
    );

    expect((await ivoClient.bookkeeping.partyStatement({ ...acme, partyId: ivo })).party.displayName).toBe(
      "Ivo Istruttore",
    );
    await expect(ivoClient.bookkeeping.partyStatement({ ...acme, partyId: nina })).rejects.toMatchObject(forbidden);
    await expect(ivoClient.bookkeeping.partyStatement({ ...acme, partyId: anna })).rejects.toMatchObject(forbidden);
    await expect(ivoClient.bookkeeping.openItems({ ...acme, partyId: anna })).rejects.toMatchObject(forbidden);
    await expect(ivoClient.bookkeeping.rendiconto({ ...acme, mode: "cash", year: 2026 })).rejects.toMatchObject(
      forbidden,
    );
    await expect(ivoClient.bookkeeping.registroIvaMinori({ ...acme, year: 2026 })).rejects.toMatchObject(forbidden);
  });

  test("the secretary posts member operations and any outing; treasury operations wait for the treasurer", async () => {
    expect((await submit(sara, "membership", card(await actors.person("Tessera Sara")))).operation.status).toBe(
      "posted",
    );
    expect((await submit(sara, "outing", outing(nina))).operation.status).toBe("posted");

    const draft = await submit(sara, "expense", expense);
    expect(draft.operation.status).toBe("draft");
    expect(await entriesOf(draft.operation.id)).toBe(0);
    // Approving is posting: the secretary cannot approve what she could not post.
    await expect(sara.bookkeeping.approveDraft(mutation(draft.operation.id))).rejects.toMatchObject(forbidden);

    const approved = await alice.bookkeeping.approveDraft(mutation(draft.operation.id));
    expect(approved.operation).toMatchObject({ status: "posted", createdByUserId: "usr_sara" });
    expect(await postings(draft.operation.id)).toEqual([
      ["5040", 4000],
      ["1000", -4000],
    ]);
    expect(await scalar("select posted_by_user_id from bk_operations where id = ?", draft.operation.id)).toBe(
      "usr_alice",
    );

    await expect(
      sara.bookkeeping.voidOperation({ ...mutation(draft.operation.id), reason: "x" }),
    ).rejects.toMatchObject(forbidden);
    expect((await sara.bookkeeping.partyStatement({ ...acme, partyId: anna })).party.displayName).toBe("Anna Accesso");
    // The secretary sees what instructors are owed too: the directory shows every party's balances.
    expect((await sara.bookkeeping.partyStatement({ ...acme, partyId: ivo })).instructor).not.toBeNull();
    await expect(sara.bookkeeping.rendiconto({ ...acme, mode: "accrual", year: 2026 })).rejects.toMatchObject(
      forbidden,
    );
    await expect(sara.bookkeeping.closePeriod({ ...acme, year: 2026 })).rejects.toMatchObject(forbidden);
  });

  test("a draft saved under another version of its operation is opened and saved again, not approved", async () => {
    const draft = await submit(ivoClient, "membership", card(await actors.person("Bozza Vecchia")));
    await env.DB.prepare("update bk_operations set recipe_version = 0 where id = ?").bind(draft.operation.id).run();
    await expect(sara.bookkeeping.approveDraft(mutation(draft.operation.id))).rejects.toMatchObject({
      code: "DRAFT_OUTDATED",
      status: 409,
    });
    expect(await entriesOf(draft.operation.id)).toBe(0);
    await sara.bookkeeping.discardDraft(mutation(draft.operation.id));
  });

  test("the secretary approves an instructor's draft, which is checked again as of now", async () => {
    const person = await actors.person("Bozza Due");
    const draft = await submit(ivoClient, "membership", card(person));
    const approved = await sara.bookkeeping.approveDraft(mutation(draft.operation.id));
    expect(approved.operation.status).toBe("posted");
    expect(await entriesOf(draft.operation.id)).toBe(1);
    // Approving twice posts once.
    expect((await sara.bookkeeping.approveDraft(mutation(draft.operation.id))).operation.status).toBe("posted");
    expect(await entriesOf(draft.operation.id)).toBe(1);

    // A draft that stopped being valid while it waited is refused, and stays a draft.
    const stale = await submit(ivoClient, "membership", card(await actors.person("Bozza Tre")));
    await submit(alice, "membership", stale.operation.input);
    await expect(sara.bookkeeping.approveDraft(mutation(stale.operation.id))).rejects.toMatchObject({
      code: "DUPLICATE_MEMBERSHIP",
    });
    expect(await scalar("select status from bk_operations where id = ?", stale.operation.id)).toBe("draft");
  });

  test("the auditor reads everything and changes nothing", async () => {
    expect((await auditor.bookkeeping.rendiconto({ ...acme, mode: "cash", year: 2026 })).tieOut?.ok).toBe(true);
    expect((await auditor.bookkeeping.partyStatement({ ...acme, partyId: anna })).party.id).toBe(anna);
    expect((await auditor.bookkeeping.partyStatement({ ...acme, partyId: ivo })).party.id).toBe(ivo);
    const all = await auditor.bookkeeping.listOperations(acme);
    expect(new Set(all.map((operation) => operation.createdByUserId)).size).toBeGreaterThan(1);

    await expect(submit(auditor, "outing", outing(ivo))).rejects.toMatchObject(forbidden);
    await expect(submit(auditor, "cash_deposit", { date: "2026-06-10", amountCents: 100 })).rejects.toMatchObject(
      forbidden,
    );
    await expect(
      auditor.bookkeeping.voidOperation({ ...mutation(all[0]?.id ?? ""), reason: "x" }),
    ).rejects.toMatchObject(forbidden);
    await expect(
      auditor.directory.createParty({
        idempotencyKey: key(),
        ...acme,
        kind: "person",
        displayName: "Nessuno",
        tags: [],
      }),
    ).rejects.toMatchObject(forbidden);
  });
});

describe("voiding", () => {
  test("an instructor takes back today's own outing, as long as no money changed hands", async () => {
    const mine = await submit(ivoClient, "outing", outing(ivo, day()));
    const voided = await ivoClient.bookkeeping.voidOperation({
      ...mutation(mine.operation.id),
      reason: "Barca sbagliata",
    });
    expect(voided).toMatchObject({ status: "voided", voidReason: "Barca sbagliata" });
    expect(await scalar("select voided_by_user_id from bk_operations where id = ?", mine.operation.id)).toBe("usr_ivo");

    const withCash = await submit(ivoClient, "outing", outing(ivo, day(), { paidCash: true }));
    const yesterday = await submit(ivoClient, "outing", outing(ivo, day(-1)));
    const secretarys = await submit(sara, "outing", outing(ivo, day()));
    for (const { operation } of [withCash, yesterday, secretarys]) {
      await expect(
        ivoClient.bookkeeping.voidOperation({ ...mutation(operation.id), reason: "x" }),
      ).rejects.toMatchObject(forbidden);
      expect(await scalar("select status from bk_operations where id = ?", operation.id)).toBe("posted");
    }
    // The treasurer can void any of them.
    expect(
      (await alice.bookkeeping.voidOperation({ ...mutation(withCash.operation.id), reason: "Errore" })).status,
    ).toBe("voided");
  });
});

describe("drafts", () => {
  test("a draft is discarded by its author or an officer, and only while it is a draft", async () => {
    const draftOf = async (client: AppRouterClient, name: string) =>
      (
        await submit(
          client,
          client === sara ? "expense" : "membership",
          client === sara ? expense : card(await actors.person(name)),
        )
      ).operation.id;
    const ivos = await draftOf(ivoClient, "Scarto Uno");
    const saras = await draftOf(sara, "");
    const second = await draftOf(ivoClient, "Scarto Due");

    await expect(ivoClient.bookkeeping.discardDraft(mutation(saras))).rejects.toMatchObject(forbidden);
    await ivoClient.bookkeeping.discardDraft(mutation(ivos));
    await sara.bookkeeping.discardDraft(mutation(second));
    expect(await scalar("select count(*) from bk_operations where id in (?, ?)", ivos, second)).toBe(0);
    await expect(alice.bookkeeping.getOperation({ ...acme, id: ivos })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const posted = await submit(alice, "cash_deposit", { date: "2026-06-10", amountCents: 100 });
    await expect(alice.bookkeeping.discardDraft(mutation(posted.operation.id))).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    await expect(alice.bookkeeping.voidOperation({ ...mutation(saras), reason: "x" })).rejects.toMatchObject({
      code: "CONFLICT",
    });

    // Two officers at once: approved twice it is posted once; approved and discarded, one of the
    // two is told so, and neither gets an error that is nobody's fault.
    const twice = await draftOf(ivoClient, "Doppia Approvazione");
    const approvals = await Promise.all([
      alice.bookkeeping.approveDraft(mutation(twice)),
      sara.bookkeeping.approveDraft(mutation(twice)),
    ]);
    expect(approvals.map((result) => result.operation.status)).toEqual(["posted", "posted"]);
    expect(await entriesOf(twice)).toBe(1);
    const contested = await draftOf(ivoClient, "Approvata O Scartata");
    const outcomes = await Promise.allSettled([
      alice.bookkeeping.approveDraft(mutation(contested)),
      sara.bookkeeping.discardDraft(mutation(contested)),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") expect(["CONFLICT", "NOT_FOUND"]).toContain(outcome.reason.code);
    }

    // The inbox lists what is waiting, with its confirmation sentence.
    const inbox = await alice.bookkeeping.listOperations({ ...acme, status: "draft" });
    expect(inbox.find((operation) => operation.id === saras)).toMatchObject({
      status: "draft",
      channel: "ui",
      summaryIt: "Spesa di 40,00\u00a0€ per Manutenzione, ormeggi e materiali barche: Grilli.",
    });
  });
});

describe("AI agent tools", () => {
  const call = (client: AppRouterClient, name: string, args: Record<string, unknown>, idempotencyKey = key()) =>
    client.agent.callTool({ ...acme, name, arguments: args, idempotencyKey });

  test("every recipe is a tool, the common ones under task-shaped names", async () => {
    const tools = await alice.agent.listTools(acme);
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "resolve_party",
        "get_pickers",
        "log_sailing_outing",
        "record_member_payment",
        "record_membership",
        "record_expense",
        "instructor_payment",
      ]),
    );
    expect(tools.filter((tool) => tool.recipeId)).toHaveLength(17);
    expect(tools.find((tool) => tool.name === "log_sailing_outing")?.fields).toHaveProperty("participants");
  });

  test("whatever an agent records is a draft, even for the treasurer, until a person approves it", async () => {
    const entries = await scalar("select count(*) from bk_journal_entries");
    const idempotencyKey = key();
    const spoken = {
      date: "2026-06-20",
      boat: "b1",
      instructor: "Ivo Istruttore",
      reimbursement: "Rimborso istruttore 2026, uscita scuola",
      participants: [{ party: "Anna Accesso", paidCash: true }],
    };
    const result = await call(alice, "log_sailing_outing", spoken, idempotencyKey);
    if (result.status !== "recorded") throw new Error(`Expected a draft, got ${result.status}`);

    expect(result.operation).toMatchObject({
      status: "draft",
      channel: "mcp_agent",
      createdByUserId: "usr_alice",
      recipeId: "outing",
    });
    // Names were resolved to ids before anything was stored.
    expect(result.operation.input).toMatchObject({
      boat: b1,
      instructor: ivo,
      reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
      participants: [{ party: anna, paidCash: true }],
    });
    expect(result.operation.summaryIt).toContain("Uscita del 20 giugno 2026 con Barca 1, istruttore Ivo Istruttore");
    expect(await scalar("select count(*) from bk_journal_entries")).toBe(entries);
    expect(
      await scalar(
        "select count(*) from bk_postings p join bk_journal_entries j on j.id = p.journal_entry_id where j.source_operation_id = ?",
        result.operation.id,
      ),
    ).toBe(0);
    // The agent retrying gets the same draft back.
    const again = await call(alice, "log_sailing_outing", spoken, idempotencyKey);
    expect(again.status === "recorded" && again.operation.id).toBe(result.operation.id);

    const treasury = await call(alice, "cash_deposit", { date: "2026-06-20", amountCents: 100 });
    expect(treasury.status === "recorded" && treasury.operation.status).toBe("draft");

    const inbox = await alice.bookkeeping.listOperations({ ...acme, status: "draft" });
    expect(inbox.map((operation) => operation.id)).toContain(result.operation.id);
    const approved = await alice.bookkeeping.approveDraft(mutation(result.operation.id));
    expect(approved.operation).toMatchObject({ status: "posted", channel: "mcp_agent" });
    expect((await postings(result.operation.id)).slice(0, 4)).toEqual([
      ["1200", 15_000],
      ["4030", -15_000],
      ["1000", 15_000],
      ["1200", -15_000],
    ]);
  });

  test("an agent acts with its user's rights, never more", async () => {
    const draft = await call(ivoClient, "record_membership", {
      ...card(""),
      member: await actors.person("Tessera Agente"),
    });
    expect(draft.status === "recorded" && draft.operation.status).toBe("draft");
    await expect(call(ivoClient, "record_expense", expense)).rejects.toMatchObject(forbidden);
    await expect(call(auditor, "log_sailing_outing", outing(ivo))).rejects.toMatchObject(forbidden);
    await expect(call(alice, "delete_everything", {})).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a card of the club's own is sold at its own price and dates, by its name, until it is retired", async () => {
    await env.DB.prepare(
      `insert into mem_card_types (id, organization_id, code, name, period_end_month, period_end_day, created_at)
       values ('crd_acme_open', 'org_acme', 'OPEN', 'Palestra Open', 6, 30, 0)`,
    ).run();
    await alice.bookkeeping.createPrice({
      ...acme,
      from: "TESSERA-CLUB-2026",
      code: "TESSERA-OPEN-2026",
      name: "Palestra Open 2026",
      grossAmountCents: 45_000,
      validFrom: "2026-01-01",
      conditions: { cardType: "OPEN" },
    });
    expect((await alice.bookkeeping.getPickers(acme)).cardTypes).toContainEqual({
      code: "OPEN",
      name: "Palestra Open",
      active: true,
    });
    const args = async (cards: string[]) => ({
      member: await actors.person(`Tessera ${key().slice(0, 8)}`),
      date: "2026-03-01",
      seasonYear: 2026,
      cards,
      paidNow: false,
    });

    const draft = await call(alice, "record_membership", await args(["palestra open", "CLUB"]));
    if (draft.status !== "recorded") throw new Error(draft.status);
    expect(draft.operation.summary.values.cards).toBe("Palestra Open + Club");
    const { operation } = await alice.bookkeeping.approveDraft(mutation(draft.operation.id));
    expect(await postings(operation.id)).toEqual([
      ["1200", 45_000],
      ["4010", -45_000],
      ["1200", 2000],
      ["4010", -2000],
    ]);
    expect(
      await scalar(
        "select valid_to from dir_memberships where card_type = 'OPEN' and source_operation_id = ?",
        operation.id,
      ),
    ).toBe("2026-06-30");

    expect(await call(alice, "record_membership", await args(["Platinum"]))).toMatchObject({
      status: "needs_disambiguation",
      unresolved: [{ field: "cards.0", query: "Platinum" }],
    });
    await alice.memberships.updateCardType({ ...acme, code: "OPEN", active: false });
    await expect(submit(alice, "membership", await args(["OPEN"]))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("two people called Marco: the agent is asked which one, and nothing is recorded", async () => {
    const rossi = await actors.member("Marco Rossi");
    const bianchi = await actors.person("Marco Bianchi");
    const before = await operations();

    const lookup = await alice.directory.resolveParty({ ...acme, query: "marco" });
    expect(lookup.status).toBe("ambiguous");
    // Seeded demo member Marco Socio may also match; verify Rossi (active) precedes Bianchi (inactive).
    const rossiIdx = lookup.candidates.findIndex((c) => c.id === rossi);
    const bianchiIdx = lookup.candidates.findIndex((c) => c.id === bianchi);
    expect(rossiIdx).toBeGreaterThanOrEqual(0);
    expect(lookup.candidates[rossiIdx]?.isActiveMember).toBe(true);
    expect(lookup.candidates[bianchiIdx]?.isActiveMember).toBe(false);
    expect(rossiIdx).toBeLessThan(bianchiIdx);

    const result = await call(alice, "log_sailing_outing", {
      ...outing(ivo),
      participants: [{ party: "Marco", paidCash: false }],
    });
    expect(result).toMatchObject({
      status: "needs_disambiguation",
      unresolved: [{ field: "participants.0.party", query: "Marco" }],
    });
    expect(await operations()).toBe(before);

    // The full name, or the id the user picked, settles it.
    expect(await alice.directory.resolveParty({ ...acme, query: "Marco Rossi" })).toMatchObject({
      status: "exact",
      candidates: [{ id: rossi }],
    });
    expect(await call(alice, "resolve_party", { query: "Marco" })).toMatchObject({
      status: "ok",
      result: { status: "ambiguous" },
    });
    const settled = await call(alice, "log_sailing_outing", {
      ...outing(ivo),
      participants: [{ party: bianchi, paidCash: false }],
    });
    expect(settled.status).toBe("recorded");

    const unknown = await call(alice, "log_sailing_outing", { ...outing("Zeno"), boat: "Titanic" });
    expect(unknown).toMatchObject({
      status: "needs_disambiguation",
      unresolved: [
        { field: "boat", query: "Titanic" },
        { field: "instructor", query: "Zeno", candidates: [] },
      ],
    });
    expect(await operations()).toBe(before + 1);
  });
});

describe("directory", () => {
  test("pickers list what forms choose from, and who the caller is", async () => {
    const pickers = await ivoClient.bookkeeping.getPickers(acme);
    expect(pickers.self).toMatchObject({ id: ivo, displayName: "Ivo Istruttore" });
    expect(pickers.boats).toHaveLength(5);
    expect(pickers.courses.map((course) => course.code)).toEqual([
      "PAT-2026-10",
      "VELA-BASE-2026-05",
      "VELA-PERF-2026-06",
    ]);
    expect(pickers.expenseAccounts).toContainEqual({
      code: "5040",
      name: "Manutenzione, ormeggi e materiali barche",
      fiscalNature: "institutional",
    });
    expect(pickers.incomeAccounts.map((account) => account.code)).toContain("4030");
    // A sale's form offers commercial income only: the account's nature says which.
    expect(pickers.incomeAccounts.find((account) => account.code === "4110")?.fiscalNature).toBe("commercial");
    expect(pickers.federations.map((party) => party.code).sort()).toEqual(["FIV", "UISP"]);
    expect(pickers.federations.map((party) => party.displayName).sort()).toEqual(["Federazione Italiana Vela", "UISP"]);
    expect((await alice.bookkeeping.getPickers(acme)).self).toBeNull();
  });

  test("search narrows by tag and never returns tax codes", async () => {
    const instructors = await alice.directory.resolveParty({ ...acme, query: "", filterTag: "instructor" });
    expect(instructors.candidates.map((candidate) => candidate.id).sort()).toEqual([nina, ivo].sort());
    expect(await alice.directory.resolveParty({ ...acme, query: "Nina", filterTag: "supplier" })).toEqual({
      status: "not_found",
      candidates: [],
    });
    await actors.person("Segreto Fiscale", { taxCode: "SGRFSC80A01H501U" });
    const [found] = (await alice.directory.resolveParty({ ...acme, query: "Segreto" })).candidates;
    expect(found).not.toHaveProperty("taxCode");
    // `%` and `_` are not wildcards for the caller: they are looked for as typed.
    expect((await alice.directory.resolveParty({ ...acme, query: "%%%" })).candidates).toEqual([]);
  });

  test("anyone on staff adds a person; tagging and linking a login is for officers", async () => {
    const guest = await ivoClient.directory.createParty({
      idempotencyKey: key(),
      ...acme,
      kind: "person",
      displayName: "Ospite Molo",
      tags: [],
    });
    expect(guest).toMatchObject({ displayName: "Ospite Molo", tags: [] });
    await expect(
      ivoClient.directory.createParty({
        idempotencyKey: key(),
        ...acme,
        kind: "person",
        displayName: "Finto Istruttore",
        tags: ["instructor"],
      }),
    ).rejects.toMatchObject(forbidden);
    await expect(
      ivoClient.directory.createParty({
        idempotencyKey: key(),
        ...acme,
        kind: "person",
        displayName: "Finta Sara",
        tags: [],
        userEmail: "sara@example.com",
      }),
    ).rejects.toMatchObject(forbidden);

    const sarasParty = {
      ...acme,
      kind: "person" as const,
      displayName: "Sara Segretaria",
      tags: ["instructor" as const],
      userEmail: "sara@example.com",
      idempotencyKey: key(),
    };
    const linked = await alice.directory.createParty(sarasParty);
    expect((await sara.bookkeeping.getPickers(acme)).self?.id).toBe(linked.id);
    // The same request again is the same person, not "already linked".
    expect((await alice.directory.createParty(sarasParty)).id).toBe(linked.id);
    // Now that she is an instructor with a login, her own outings are hers.
    expect(await scalar("select user_id from dir_parties where id = ?", linked.id)).toBe("usr_sara");
    await expect(
      alice.directory.createParty({
        idempotencyKey: key(),
        ...acme,
        kind: "person",
        displayName: "Sara Bis",
        tags: [],
        userEmail: "sara@example.com",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      alice.directory.createParty({
        idempotencyKey: key(),
        ...acme,
        kind: "person",
        displayName: "Nessuno",
        tags: [],
        userEmail: "nobody@example.com",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a double tap on “add”, or a retry after a lost answer, adds the person once", async () => {
    const guest = { ...acme, kind: "person" as const, displayName: "Doppio Tocco", tags: [], idempotencyKey: key() };
    const [first, second] = await Promise.all([
      ivoClient.directory.createParty(guest),
      ivoClient.directory.createParty(guest),
    ]);
    const retried = await ivoClient.directory.createParty(guest);
    expect([second.id, retried.id]).toEqual([first.id, first.id]);
    expect(await scalar("select count(*) from dir_parties where display_name = 'Doppio Tocco'")).toBe(1);
    // The same key for someone else is another request's key, not a retry.
    await expect(ivoClient.directory.createParty({ ...guest, displayName: "Altro Nome" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
      status: 409,
    });
    await expect(ivoClient.directory.createParty({ ...guest, idempotencyKey: "short" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
