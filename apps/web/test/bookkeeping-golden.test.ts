import { env } from "cloudflare:workers";
import type { AppRouterClient } from "@capp/api";
import { createDb } from "@capp/api/runtime";
import { seed } from "@capp/api/testing";
import { beforeAll, describe, expect, test } from "vitest";
import { acme, balance, createActors, key, liquid, openItems, postings, rows, scalar, signIn } from "./ledger.ts";

// The golden scenarios: one season of a sailing school, recorded through the API and checked in
// D1 posting by posting. They run in order against the same books, like the real thing.

let alice: AppRouterClient;
let sara: AppRouterClient;
let ivoClient: AppRouterClient;
let actors: ReturnType<typeof createActors>;
const ivo = "pty_acme_ivo";
const cantiere = "pty_acme_cantiere";
const people: Record<"anna" | "bruno" | "carlo" | "dario" | "elena" | "fabio" | "giulia" | "luca", string> = {
  anna: "",
  bruno: "",
  carlo: "",
  dario: "",
  elena: "",
  fabio: "",
  giulia: "",
  luca: "",
};
let b1 = "";
let b4 = "";
let course = "";
let uisp = "";

/** What a party owes, in the shape the scenarios were written against. */
const statement = async (partyId: string) => {
  const { summary, receivables } = await alice.bookkeeping.partyStatement({ ...acme, partyId });
  const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);
  return {
    openCharges: receivables.openItems,
    openTotalCents: sum(receivables.openItems.map((item) => item.openCents)),
    unallocatedCreditCents: receivables.unallocatedCreditCents,
    netBalanceDueCents: summary.receivableDueCents,
    depositsHeldCents: summary.depositsHeldCents,
  };
};
const itemId = async (partyId: string, description: string, direction?: "receivable" | "payable") => {
  const items = await alice.bookkeeping.openItems({ ...acme, partyId, direction });
  const found = items.find((item) => item.description === description);
  if (!found) throw new Error(`No open item "${description}"`);
  return found.id;
};
const SCUOLA = "RIMBORSO-USCITA-2026-SCUOLA";
const CROCIERA = "RIMBORSO-USCITA-2026-CROCIERA";
const outing = (
  date: string,
  boat: string,
  participants: [party: string, paidCash?: boolean][],
  reimbursement = SCUOLA,
) => ({
  date,
  boat,
  instructor: ivo,
  reimbursement,
  participants: participants.map(([party, paidCash = false]) => ({ party, paidCash })),
});
const voidOperation = (id: string) => alice.bookkeeping.voidOperation({ ...acme, id, reason: "Errore" });

beforeAll(async () => {
  await seed(createDb(env.DB));
  alice = await signIn("alice@example.com");
  sara = await signIn("sara@example.com");
  ivoClient = await signIn("ivo@example.com");
  actors = createActors(alice);
  for (const name of ["anna", "bruno", "carlo", "elena", "fabio"] as const) people[name] = await actors.member(name);
  for (const name of ["dario", "giulia"] as const) people[name] = await actors.person(name);
  people.luca = await actors.person("Luca Verdi", { taxCode: "VRDLCU15A01H501Z", birthDate: "2015-01-01" });
  const pickers = await alice.bookkeeping.getPickers(acme);
  const boat = (code: string) => pickers.boats.find((candidate) => candidate.code === code)?.id ?? "";
  b1 = boat("B1");
  b4 = boat("B4");
  course = pickers.courses.find((candidate) => candidate.code === "PAT-2026-10")?.id ?? "";
  uisp = pickers.federations.find((candidate) => candidate.displayName === "UISP")?.id ?? "";
});

describe("golden scenarios", () => {
  test("GS-01 composable membership cards: Club + UISP, and FIV added later in the same season", async () => {
    const card = {
      member: people.giulia,
      date: "2026-01-10",
      seasonYear: 2026,
      cards: ["CLUB", "UISP"],
      paidNow: false,
    };
    const operation = await actors.post("membership", card);

    expect(await postings(operation.id)).toEqual([
      ["1200", 2000],
      ["4010", -2000],
      ["1200", 3000],
      ["4010", -3000],
    ]);
    expect(await openItems(people.giulia)).toEqual([
      ["Tessera Club 2026", 2000, 2000],
      ["Tessera UISP 2026", 3000, 3000],
    ]);
    // Federation payable accrues when the card is issued, not when charging the member.
    expect(await balance(["2040"], uisp)).toBe(0);
    expect(
      await scalar(
        "select count(*) from dir_memberships where party_id = ? and status = 'pending_payment'",
        people.giulia,
      ),
    ).toBe(2);
    expect(operation.summaryIt).toBe("Tessera Club + UISP 2026 per giulia: 50,00\u00a0€, da incassare.");
    expect(await liquid()).toBe(0);

    // Repeating an already-held card for the same season is refused.
    await expect(actors.post("membership", { ...card, cards: ["UISP"] })).rejects.toMatchObject({
      code: "DUPLICATE_MEMBERSHIP",
      status: 409,
    });
  });

  test("GS-02 a minor's full card set paid by a parent by bank transfer: receipt 2026/0001", async () => {
    const operation = await actors.post("membership", {
      member: people.luca,
      date: "2026-01-12",
      seasonYear: 2026,
      cards: ["CLUB", "UISP", "FIV"],
      paidNow: true,
      paymentMethod: "bank_transfer",
      payer: { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" },
    });

    expect(await postings(operation.id)).toEqual([
      ["1200", 2000],
      ["4010", -2000],
      ["1200", 3000],
      ["4010", -3000],
      ["1200", 3000],
      ["4010", -3000],
      ["1010", 8000],
      ["1200", -8000],
    ]);
    expect(await openItems(people.luca)).toEqual([
      ["Tessera Club 2026", 2000, 0],
      ["Tessera UISP 2026", 3000, 0],
      ["Tessera FIV 2026", 3000, 0],
    ]);
    expect(await balance(["2040"], uisp)).toBe(0);
    expect(await liquid()).toBe(8000);
    const receipt = await alice.bookkeeping.getReceipt({ ...acme, receiptId: operation.receiptId ?? "" });
    expect(receipt).toMatchObject({
      number: "2026/0001",
      issueDate: "2026-01-12",
      beneficiary: { name: "Luca Verdi", taxCode: "VRDLCU15A01H501Z" },
      payer: { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" },
      lines: [
        { description: "Tessera Club 2026", amountCents: 2000 },
        { description: "Tessera UISP 2026", amountCents: 3000 },
        { description: "Tessera FIV 2026", amountCents: 3000 },
      ],
      totalCents: 8000,
      isTraceable: true,
    });
  });

  test("GS-03 a course paid in two halves: carries course on postings, warns if no active card", async () => {
    // The first half is the same for everyone; "entro" or "oltre" is decided later.
    const first = { member: people.giulia, course, date: "2026-02-01" };
    expect(await postings((await actors.post("course_enrollment", first)).id)).toEqual([
      ["1200", 45_000],
      ["4020", -45_000],
    ]);
    const second = { ...first, variant: "entro", date: "2026-03-01" };
    expect(await postings((await actors.post("course_enrollment", second)).id)).toEqual([
      ["1200", 25_000],
      ["4020", -25_000],
    ]);
    expect(
      await scalar("select count(*) from crs_enrollments where party_id = ? and course_id = ?", people.giulia, course),
    ).toBe(2);
    expect(await scalar("select count(*) from bk_postings where course_id = ?", course)).toBe(4);
    // One person on the course, however many times they were charged.
    expect((await alice.courses.listCourses(acme)).find((row) => row.id === course)?.participantCount).toBe(1);
    // Non-blocking warning instead of refusal ("not the data police").
    const uncarded = await alice.bookkeeping.submitOperation({
      ...acme,
      recipeId: "course_enrollment",
      input: { member: people.dario, course, date: "2026-02-01" },
      idempotencyKey: key(),
    });
    expect(uncarded.operation.status).toBe("posted");
    expect(uncarded.warnings).toEqual(["MEMBERSHIP_NOT_ACTIVE"]);
    // Void Dario's uncarded test entry so subsequent season totals stay unchanged.
    await voidOperation(uncarded.operation.id);
  });

  test("GS-04 outing with three members, one paying cash at the dock", async () => {
    const operation = await actors.post(
      "outing",
      outing("2026-06-10", b1, [[people.anna, true], [people.bruno], [people.carlo]]),
    );

    expect(await postings(operation.id)).toEqual([
      ["1200", 5000],
      ["4030", -5000],
      ["1000", 5000],
      ["1200", -5000],
      ["1200", 5000],
      ["4030", -5000],
      ["1200", 5000],
      ["4030", -5000],
      ["5010", 4000],
      ["2010", -4000],
    ]);
    expect((await statement(people.anna)).netBalanceDueCents).toBe(0);
    expect((await statement(people.bruno)).netBalanceDueCents).toBe(5000);
    expect(await openItems(people.carlo)).toEqual([["Uscita in barca Barca 1 del 2026-06-10", 5000, 5000]]);
    expect(await openItems(ivo)).toEqual([["Rimborso uscita Barca 1 del 2026-06-10", 4000, 4000]]);
    expect(await balance(["1000"])).toBe(5000);
    expect(
      await rows(
        "select boat_id, instructor_party_id, participant_party_ids_json, status from flt_boat_logs where source_operation_id = ?",
        operation.id,
      ),
    ).toEqual([
      {
        boat_id: b1,
        instructor_party_id: ivo,
        participant_party_ids_json: JSON.stringify([people.anna, people.bruno, people.carlo]),
        status: "active",
      },
    ]);
    // Dock cash for an outing issues no receipt.
    expect(operation.receiptId).toBeNull();
  });

  test("GS-05 outing with a non-member: a commercial sale, 22% VAT carved out", async () => {
    const operation = await actors.post("outing", outing("2026-06-12", b4, [[people.anna], [people.dario]], CROCIERA));

    expect(await postings(operation.id)).toEqual([
      ["1200", 7500],
      ["4030", -7500],
      ["1210", 7500],
      ["4110", -6148],
      ["2030", -1352],
      // A cruise reimburses the instructor more, whatever the boat.
      ["5010", 6000],
      ["2010", -6000],
    ]);
    expect(
      await rows(
        "select fiscal_nature from bk_postings p join bk_journal_entries j on j.id = p.journal_entry_id where j.source_operation_id = ? order by p.rowid limit 5",
        operation.id,
      ),
    ).toEqual(
      ["institutional", "institutional", "commercial", "commercial", "commercial"].map((fiscal_nature) => ({
        fiscal_nature,
      })),
    );
    expect(await balance(["1210"], people.dario)).toBe(7500);
  });

  test("GS-06 partial payment by bank transfer settles the oldest charge first", async () => {
    const payment = { party: people.bruno, date: "2026-06-20", amountCents: 3000, method: "bank_transfer" };
    const operation = await actors.post("member_payment", payment);

    expect(await postings(operation.id)).toEqual([
      ["1010", 3000],
      ["1200", -3000],
    ]);
    expect(await openItems(people.bruno)).toEqual([["Uscita in barca Barca 1 del 2026-06-10", 5000, 2000]]);
    expect(await statement(people.bruno)).toMatchObject({
      openTotalCents: 2000,
      unallocatedCreditCents: 0,
      netBalanceDueCents: 2000,
    });
    expect(await scalar("select status from bk_open_items where party_id = ?", people.bruno)).toBe("partial");
    const receipt = await alice.bookkeeping.getReceipt({ ...acme, receiptId: operation.receiptId ?? "" });
    expect(receipt).toMatchObject({
      number: "2026/0002",
      payer: null,
      lines: [{ description: "Uscita in barca Barca 1 del 2026-06-10", amountCents: 3000 }],
    });
  });

  test("GS-07 card payment with a provider fee, allocated to a chosen charge", async () => {
    const openItemId = await itemId(people.anna, "Uscita in barca Barca 4 del 2026-06-12");
    const operation = await actors.post("member_payment", {
      party: people.anna,
      date: "2026-06-21",
      amountCents: 7500,
      method: "pos_card",
      providerFeeCents: 113,
      allocations: [{ openItemId, amountCents: 7500 }],
    });

    expect(await postings(operation.id)).toEqual([
      ["1030", 7387],
      ["5060", 113],
      ["1200", -7500],
    ]);
    expect((await statement(people.anna)).openCharges).toEqual([]);
    expect(await scalar("select kind from bk_allocations where settlement_operation_id = ?", operation.id)).toBe(
      "pos_payment",
    );
  });

  test("GS-08 rental to a non-member with a security deposit in cash", async () => {
    const operation = await actors.post("boat_rental", {
      party: people.dario,
      boat: b4,
      date: "2026-07-05",
      depositCents: 20_000,
      depositMethod: "cash",
    });

    expect(await postings(operation.id)).toEqual([
      ["1210", 18_300],
      ["4110", -15_000],
      ["2030", -3300],
      ["1000", 20_000],
      ["2050", -20_000],
    ]);
    // The deposit is held on trust: shown beside the balance, never netted against it.
    expect(await statement(people.dario)).toMatchObject({ netBalanceDueCents: 25_800, depositsHeldCents: 20_000 });
    expect(operation.receiptId).toBeNull();
  });

  test("GS-09 the deposit is returned in part and kept in part", async () => {
    const deposit = { party: people.dario, boat: b4, date: "2026-07-06", method: "cash", reason: "Graffio" };
    await expect(
      actors.post("deposit_release", { ...deposit, returnCents: 20_000, forfeitCents: 1 }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const operation = await actors.post("deposit_release", { ...deposit, returnCents: 15_000, forfeitCents: 5000 });

    expect(await postings(operation.id)).toEqual([
      ["2050", 15_000],
      ["1000", -15_000],
      ["2050", 5000],
      ["4220", -5000],
    ]);
    expect((await statement(people.dario)).depositsHeldCents).toBe(0);
    await expect(actors.post("deposit_release", { ...deposit, returnCents: 1, forfeitCents: 0 })).rejects.toMatchObject(
      {
        code: "BAD_REQUEST",
      },
    );
  });

  test("GS-10 expenses: paid on the spot, or owed to a supplier and paid later", async () => {
    const expense = { expenseAccountCode: "5040", fiscalNature: "institutional", notes: "Cime e parabordi" };
    const paid = await actors.post("expense", {
      ...expense,
      date: "2026-07-07",
      amountCents: 8000,
      boat: b1,
      paidNow: true,
      paymentMethod: "cash",
    });
    expect(await postings(paid.id)).toEqual([
      ["5040", 8000],
      ["1000", -8000],
    ]);

    const owed = await actors.post("expense", {
      ...expense,
      date: "2026-07-08",
      amountCents: 20_000,
      paidNow: false,
      supplier: cantiere,
      invoiceRef: "FT 12",
    });
    expect(await postings(owed.id)).toEqual([
      ["5040", 20_000],
      ["2020", -20_000],
    ]);
    expect(await openItems(cantiere)).toEqual([["Cime e parabordi", 20_000, 20_000]]);

    const payment = await actors.post("supplier_payment", {
      supplier: cantiere,
      date: "2026-07-10",
      apAllocations: [{ openItemId: await itemId(cantiere, "Cime e parabordi"), amountCents: 20_000 }],
      method: "bank_transfer",
    });
    expect(await postings(payment.id)).toEqual([
      ["2020", 20_000],
      ["1010", -20_000],
    ]);
    expect(await openItems(cantiere)).toEqual([["Cime e parabordi", 20_000, 0]]);
    expect(await balance(["2020"])).toBe(0);
  });

  test("GS-11 an advance payment, later applied to a charge without a new journal entry", async () => {
    const advance = await actors.post("member_payment", {
      party: people.elena,
      date: "2026-07-11",
      amountCents: 6000,
      method: "cash",
    });
    expect(await postings(advance.id)).toEqual([
      ["1000", 6000],
      ["1200", -6000],
    ]);
    expect(await statement(people.elena)).toMatchObject({ unallocatedCreditCents: 6000, netBalanceDueCents: -6000 });
    const receipt = await alice.bookkeeping.getReceipt({ ...acme, receiptId: advance.receiptId ?? "" });
    expect(receipt.lines).toEqual([{ description: "Acconto su quote e attività", amountCents: 6000 }]);

    await actors.post("outing", outing("2026-07-12", b1, [[people.elena]]));
    expect(await statement(people.elena)).toMatchObject({
      openTotalCents: 15_000,
      unallocatedCreditCents: 6000,
      netBalanceDueCents: 9000,
    });

    // Step 2: the credit is put on the charge. Allocations only.
    const entries = await scalar("select count(*) from bk_journal_entries");
    const openItemId = await itemId(people.elena, "Uscita in barca Barca 1 del 2026-07-12");
    const apply = {
      ...acme,
      partyId: people.elena,
      allocations: [{ openItemId, amountCents: 6000 }],
      date: "2026-07-12",
      idempotencyKey: key(),
    };
    expect(await alice.bookkeeping.applyCredit(apply)).toEqual({ appliedCents: 6000 });
    // A retry on a weak connection applies nothing twice.
    expect(await alice.bookkeeping.applyCredit(apply)).toEqual({ appliedCents: 6000 });
    // The same key for another amount is another request, not a retry.
    await expect(
      alice.bookkeeping.applyCredit({ ...apply, allocations: [{ openItemId, amountCents: 5000 }] }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409 });

    expect(await scalar("select count(*) from bk_journal_entries")).toBe(entries);
    expect(await openItems(people.elena)).toEqual([["Uscita in barca Barca 1 del 2026-07-12", 15_000, 9000]]);
    expect(await statement(people.elena)).toMatchObject({
      openTotalCents: 9000,
      unallocatedCreditCents: 0,
      netBalanceDueCents: 9000,
    });
    expect(
      await rows("select kind, settlement_operation_id from bk_allocations where open_item_id = ?", openItemId),
    ).toEqual([{ kind: "cash_payment", settlement_operation_id: advance.id }]);
    await expect(alice.bookkeeping.applyCredit({ ...apply, idempotencyKey: key() })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  test("GS-12 paying an instructor: what they owe is netted, the rest goes out by bank", async () => {
    const rental = await actors.post("boat_rental", { party: ivo, boat: b4, date: "2026-07-13" });
    // Instructors rent at half price.
    expect(await postings(rental.id)).toEqual([
      ["1200", 7500],
      ["4040", -7500],
    ]);

    const { operation, warnings } = await alice.bookkeeping.submitOperation({
      ...acme,
      recipeId: "instructor_payment",
      idempotencyKey: key(),
      input: {
        instructor: ivo,
        date: "2026-07-31",
        apAllocations: [
          { openItemId: await itemId(ivo, "Rimborso uscita Barca 1 del 2026-06-10"), amountCents: 4000 },
          { openItemId: await itemId(ivo, "Rimborso uscita Barca 4 del 2026-06-12"), amountCents: 6000 },
        ],
        arNettingAllocations: [
          { openItemId: await itemId(ivo, "Noleggio barca Barca 4 del 2026-07-13"), amountCents: 7500 },
        ],
        method: "bank_transfer",
      },
    });

    expect(warnings).toEqual([]);
    expect(await postings(operation.id)).toEqual([
      ["2010", 7500],
      ["1200", -7500],
      ["2010", 2500],
      ["1010", -2500],
    ]);
    expect(
      await rows(
        "select kind, amount_cents from bk_allocations where settlement_operation_id = ? order by rowid",
        operation.id,
      ),
    ).toEqual([
      { kind: "netting", amount_cents: 7500 },
      { kind: "netting", amount_cents: 4000 },
      { kind: "netting", amount_cents: 3500 },
      { kind: "bank_payment", amount_cents: 2500 },
    ]);
    expect((await statement(ivo)).netBalanceDueCents).toBe(0);
    const { payables, instructor } = await alice.bookkeeping.partyStatement({
      ...acme,
      partyId: ivo,
      month: "2026-07",
    });
    expect(payables.openItems).toMatchObject([
      { description: "Rimborso uscita Barca 1 del 2026-07-12", openCents: 4000 },
    ]);
    expect(instructor).toMatchObject({
      groups: [{ month: "2026-07", boatName: "Barca 1", openCents: 4000, count: 1 }],
      openTotalCents: 4000,
      monthSettledGrossCents: 10_000,
      ytdSettledGrossCents: 10_000,
      monthlyCapCents: null,
      capExceeded: false,
    });
    expect(operation.summaryIt).toBe(
      "Rimborso a Ivo Istruttore: 25,00\u00a0€ pagati, 75,00\u00a0€ compensati con quanto deve.",
    );
  });

  test("GS-13 cash goes to the bank, and the card provider pays out less its fee", async () => {
    const deposit = await actors.post("cash_deposit", { date: "2026-08-01", amountCents: 5000 });
    expect(await postings(deposit.id)).toEqual([
      ["1010", 5000],
      ["1000", -5000],
    ]);
    const payout = await actors.post("card_payout", {
      date: "2026-08-02",
      provider: "pos_card",
      grossCents: 7387,
      batchFeeCents: 50,
    });
    expect(await postings(payout.id)).toEqual([
      ["1010", 7337],
      ["5060", 50],
      ["1030", -7387],
    ]);
    expect(await balance(["1030"])).toBe(0);
  });

  test("GS-14 a discount lowers what is owed; a refund hands money back", async () => {
    const refund = { incomeAccountCode: "4030", reason: "Uscita interrotta per maltempo" };
    const discount = await actors.post("member_refund", {
      ...refund,
      party: people.carlo,
      date: "2026-08-03",
      amountCents: 2000,
      refundNow: false,
    });
    expect(await postings(discount.id)).toEqual([
      ["4030", 2000],
      ["1200", -2000],
    ]);
    expect(await openItems(people.carlo)).toEqual([["Uscita in barca Barca 1 del 2026-06-10", 5000, 3000]]);
    expect(await scalar("select kind from bk_allocations where settlement_operation_id = ?", discount.id)).toBe(
      "credit_note",
    );

    const repaid = await actors.post("member_refund", {
      ...refund,
      party: people.anna,
      date: "2026-08-04",
      amountCents: 5000,
      refundNow: true,
      method: "bank_transfer",
    });
    expect(await postings(repaid.id)).toEqual([
      ["4030", 5000],
      ["1200", -5000],
      ["1200", 5000],
      ["1010", -5000],
    ]);
    expect(await statement(people.anna)).toMatchObject({ unallocatedCreditCents: 0, netBalanceDueCents: 0 });
  });

  test("GS-15 a commercial sale: half the VAT is owed and 3% of proceeds is the IRES base (L. 398/1991)", async () => {
    const rental = await actors.post("boat_rental", { party: people.dario, boat: b4, date: "2026-09-01" });
    expect(await postings(rental.id)).toEqual([
      ["1210", 18_300],
      ["4110", -15_000],
      ["2030", -3300],
    ]);
    const payment = await actors.post("member_payment", {
      party: people.dario,
      date: "2026-09-02",
      amountCents: 18_300,
      method: "bank_transfer",
      allocations: [
        { openItemId: await itemId(people.dario, "Noleggio barca Barca 4 del 2026-09-01"), amountCents: 18_300 },
      ],
    });
    expect(await postings(payment.id)).toEqual([
      ["1010", 18_300],
      ["1210", -18_300],
    ]);
    // A commercial customer gets an invoice, not a members' receipt.
    expect(payment.receiptId).toBeNull();

    const register = await alice.bookkeeping.registroIvaMinori({ ...acme, year: 2026 });
    expect(register.months[8]).toEqual({
      label: "2026-09",
      imponibileCents: 15_000,
      ivaIncassataCents: 3300,
      ivaDovutaForfaitCents: 1650,
    });
    expect(register.months[5]).toEqual({
      label: "2026-06",
      imponibileCents: 6148,
      ivaIncassataCents: 1352,
      ivaDovutaForfaitCents: 676,
    });
    expect(register.quarters.map((quarter) => quarter.ivaDovutaForfaitCents)).toEqual([0, 676, 3300, 0]);
    expect(register).toMatchObject({
      ytdCommercialTotalCents: 36_148,
      ceilingCents: 40_000_000,
      ceilingExceeded: false,
      // 36 148 × 3% = 1084.44
      iresForfaitBaseCents: 1084,
    });
  });

  test("GS-16 federation payable accrues at card issuance time and is forwarded", async () => {
    const lucaUisp = String(
      await scalar(
        "select id from dir_memberships where party_id = ? and card_type = 'UISP' and status = 'active'",
        people.luca,
      ),
    );
    const issue = (externalCardNumber: string) =>
      alice.memberships.markCardIssued({
        ...acme,
        membershipId: lucaUisp,
        externalCardNumber,
        issuancePriceCode: "EMISSIONE-UISP-SOCIO-2026",
        date: "2026-09-01",
      });
    const voidIssue = async () => {
      await voidOperation(
        String(await scalar("select issuance_operation_id from dir_memberships where id = ?", lucaUisp)),
      );
      expect(await balance(["2040"], uisp)).toBe(0);
    };
    // Voiding an issue puts the card back in the queue: it can be issued again, as it was or corrected.
    await issue("UISP-2026-0001");
    await voidIssue();
    expect(await issue("UISP-2026-0001")).toMatchObject({ federationStatus: "issued" });
    expect(await balance(["2040"], uisp)).toBe(-800);
    await voidIssue();
    // Asked twice at once, it is still owed once.
    await Promise.allSettled([issue("UISP-2026-0002"), issue("UISP-2026-0002")]);
    expect(await issue("UISP-2026-0002")).toMatchObject({
      federationStatus: "issued",
      externalCardNumber: "UISP-2026-0002",
    });
    expect(await balance(["2040"], uisp)).toBe(-800);

    const operation = await actors.post("federation_remittance", {
      federation: uisp,
      date: "2026-09-05",
      amountCents: 800,
      notes: "Tessere gennaio",
    });
    expect(await postings(operation.id)).toEqual([
      ["2040", 800],
      ["1010", -800],
    ]);
    expect(await balance(["2040"], uisp)).toBe(0);
  });

  test("GS-17 an uncollectable charge is written off", async () => {
    const operation = await actors.post("write_off", {
      party: people.bruno,
      date: "2026-09-10",
      openItems: [await itemId(people.bruno, "Uscita in barca Barca 1 del 2026-06-10")],
      boardResolutionRef: "CD 3/2026",
    });
    expect(await postings(operation.id)).toEqual([
      ["5090", 2000],
      ["1200", -2000],
    ]);
    expect(await rows("select status from bk_open_items where party_id = ?", people.bruno)).toEqual([
      { status: "written_off" },
    ]);
    expect((await statement(people.bruno)).netBalanceDueCents).toBe(0);
  });

  test("GS-18 voiding: the payment first, then the charge; the receipt keeps its number", async () => {
    const charge = await actors.post("outing", outing("2026-09-15", b1, [[people.fabio]]));
    const payment = await actors.post("member_payment", {
      party: people.fabio,
      date: "2026-09-16",
      amountCents: 15_000,
      method: "bank_transfer",
    });
    const before = await liquid();

    await expect(voidOperation(charge.id)).rejects.toMatchObject({ code: "DOWNSTREAM_ALLOCATIONS", status: 409 });
    expect(await scalar("select status from bk_operations where id = ?", charge.id)).toBe("posted");

    expect(await voidOperation(payment.id)).toMatchObject({ status: "voided", voidReason: "Errore" });
    // The reversal mirrors the entry, on the original date.
    expect(
      await rows(
        `select a.code, p.amount_cents, j.entry_date from bk_postings p join bk_journal_entries j on j.id = p.journal_entry_id
         join bk_accounts a on a.id = p.account_id where j.source_operation_id = ? and j.reverses_entry_id is not null order by p.rowid`,
        payment.id,
      ),
    ).toEqual([
      { code: "1010", amount_cents: -15_000, entry_date: "2026-09-16" },
      { code: "1200", amount_cents: 15_000, entry_date: "2026-09-16" },
    ]);
    expect(await liquid()).toBe(before - 15_000);
    expect(await openItems(people.fabio)).toEqual([["Uscita in barca Barca 1 del 2026-09-15", 15_000, 15_000]]);
    expect(await alice.bookkeeping.getReceipt({ ...acme, receiptId: payment.receiptId ?? "" })).toMatchObject({
      number: "2026/0005",
      status: "voided",
      voidReason: "Errore",
    });

    expect((await voidOperation(charge.id)).status).toBe("voided");
    expect(await openItems(people.fabio)).toEqual([]);
    expect(await balance(["1200"], people.fabio)).toBe(0);
    expect(await statement(people.fabio)).toMatchObject({ openCharges: [], netBalanceDueCents: 0 });
    expect(await scalar("select status from flt_boat_logs where source_operation_id = ?", charge.id)).toBe("voided");
    // The instructor's reimbursement for that outing went with it.
    expect((await openItems(ivo)).map(([description]) => description)).not.toContain(
      "Rimborso uscita Barca 1 del 2026-09-15",
    );
    // Voiding twice changes nothing.
    expect((await voidOperation(charge.id)).status).toBe("voided");
    expect(await scalar("select count(*) from bk_journal_entries where source_operation_id = ?", charge.id)).toBe(2);
  });

  test("GS-19 a special price needs an officer and a reason", async () => {
    const enrolment = {
      member: people.anna,
      course,
      variant: "oltre",
      date: "2026-10-01",
      overrideAmount: 60_000,
      overrideReason: "Convenzione",
    };
    const operation = await actors.post("course_enrollment", enrolment, sara);
    expect(await postings(operation.id)).toEqual([
      ["1200", 60_000],
      ["4020", -60_000],
    ]);
    expect(await scalar("select price_snapshot_json from bk_operations where id = ?", operation.id)).toContain(
      '"grossAmountCents":55000',
    );

    const operations = await scalar("select count(*) from bk_operations");
    const special = { party: people.bruno, paidCash: false, overrideAmount: 100, overrideReason: "Amico" };
    await expect(
      ivoClient.bookkeeping.submitOperation({
        ...acme,
        recipeId: "outing",
        idempotencyKey: key(),
        input: { date: "2026-10-02", boat: b1, instructor: ivo, reimbursement: SCUOLA, participants: [special] },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(await scalar("select count(*) from bk_operations")).toBe(operations);
  });

  test("GS-20 a 2026 charge paid in 2027: 2026 by accrual, 2027 by cash, and cash ties out", async () => {
    await actors.post("outing", outing("2026-12-20", b1, [[people.carlo]]));
    const closing2026 = await liquid();
    await actors.post("member_payment", {
      party: people.carlo,
      date: "2027-01-10",
      amountCents: 15_000,
      method: "bank_transfer",
      allocations: [
        { openItemId: await itemId(people.carlo, "Uscita in barca Barca 1 del 2026-12-20"), amountCents: 15_000 },
      ],
    });
    const accrual = (year: number) => alice.bookkeeping.books.incomeStatement({ ...acme, year });
    const cash = (year: number) => alice.bookkeeping.rendiconto({ ...acme, year });
    const lines = (list: { kind: string; accountCode: string; totalCents: number }[]) =>
      list.map((row) => [row.kind, row.accountCode, row.totalCents]);

    // Every outing of the year, less the two credit notes: 15 000 + 7500 + 15 000 + 15 000 − 7000.
    expect((await accrual(2026)).income.lines.find((line) => line.code === "4030")).toMatchObject({
      institutionalCents: 45_500,
    });
    expect((await accrual(2027)).income.lines).toEqual([]);

    const cash2027 = await cash(2027);
    expect(lines(cash2027.inflows)).toEqual([["account", "4030", 15_000]]);
    expect(cash2027.outflows).toEqual([]);
    expect(cash2027.tieOut).toEqual({
      openingLiquidCents: closing2026,
      closingLiquidCents: closing2026 + 15_000,
      ok: true,
    });

    const cash2026 = await cash(2026);
    expect(lines(cash2026.inflows)).toEqual([
      ["account", "2030", 3300],
      ["account", "4010", 8000],
      ["account", "4030", 21_500],
      ["account", "4110", 15_000],
      ["account", "4220", 5000],
    ]);
    expect(lines(cash2026.outflows)).toEqual([
      ["refunds", "1200", 5000],
      ["payables", "2040", 800],
      ["account", "5010", 2500],
      ["account", "5040", 28_000],
      ["account", "5060", 163],
    ]);
    expect(cash2026).toMatchObject({
      totalInflowsCents: 52_800,
      totalOutflowsCents: 36_463,
      netCents: 16_337,
      tieOut: { openingLiquidCents: 0, closingLiquidCents: 16_337, ok: true },
    });
    // Inflows − outflows = Δ(1000 + 1010 + 1030), straight from the ledger.
    expect(closing2026).toBe(16_337);
    expect(cash2026.inflows.find((row) => row.accountCode === "4110")).toMatchObject({
      commercialCents: 15_000,
      institutionalCents: 0,
    });
  });

  // ── One party, many roles (2027) ──

  let marta = "";
  const partyStatement = (partyId: string, month?: string) =>
    alice.bookkeeping.partyStatement({ ...acme, partyId, ...(month ? { month } : {}) });
  const teach = async (instructor: string, dates: string[]) => {
    const student = await actors.member(`Allievo ${dates[0]}`, 2027);
    for (const date of dates) {
      await actors.post("outing", {
        date,
        boat: b4,
        instructor,
        reimbursement: CROCIERA,
        participants: [{ party: student, paidCash: true }],
      });
    }
  };
  const openOf = async (partyId: string, direction: "receivable" | "payable") =>
    alice.bookkeeping.openItems({ ...acme, partyId, direction });

  test("GS-21 an instructor rents a boat and teaches two outings: netted, the rest paid by bank", async () => {
    marta = await actors.member("Marta Istruttrice", 2027, { tags: ["instructor"] });
    await actors.post("boat_rental", { party: marta, boat: b4, date: "2027-03-01" });
    await teach(marta, ["2027-03-05", "2027-03-06"]);

    expect((await partyStatement(marta, "2027-03")).summary).toMatchObject({
      receivableDueCents: 7500,
      payableDueCents: 12_000,
      netPositionCents: -4500,
      nettableInstructorCents: 7500,
    });
    const nettable = await alice.directory.listParties({ ...acme, balance: "nettable" });
    expect(nettable.find((row) => row.id === marta)?.balances.netPositionCents).toBe(-4500);

    const [rental] = await openOf(marta, "receivable");
    const lessons = await openOf(marta, "payable");
    const payment = await actors.post("instructor_payment", {
      instructor: marta,
      date: "2027-03-31",
      apAllocations: lessons.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
      arNettingAllocations: [{ openItemId: rental?.id, amountCents: 7500 }],
      method: "bank_transfer",
    });
    expect(await postings(payment.id)).toEqual([
      ["2010", 7500],
      ["1200", -7500],
      ["2010", 4500],
      ["1010", -4500],
    ]);
    const after = await partyStatement(marta, "2027-03");
    expect(after.summary).toMatchObject({ receivableDueCents: 0, payableDueCents: 0, netPositionCents: 0 });
    // Netted or paid, the whole 120 counts towards the monthly cap.
    expect(after.instructor).toMatchObject({ monthSettledGrossCents: 12_000, capExceeded: false });
  });

  test("GS-22 the instructor enrols in a course and nets lesson pay against it, no money moving", async () => {
    await actors.post("course_enrollment", {
      member: marta,
      course,
      variant: "oltre",
      date: "2027-04-01",
    });
    await teach(marta, ["2027-04-05", "2027-04-06"]);
    expect((await partyStatement(marta)).summary).toMatchObject({
      receivableDueCents: 55_000,
      payableDueCents: 12_000,
      netPositionCents: 43_000,
    });

    const [courseItem] = await openOf(marta, "receivable");
    const lessons = await openOf(marta, "payable");
    const liquidBefore = await liquid();
    const netting = await actors.post("instructor_payment", {
      instructor: marta,
      date: "2027-04-30",
      apAllocations: lessons.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
      arNettingAllocations: [{ openItemId: courseItem?.id, amountCents: 12_000 }],
    });
    expect(await postings(netting.id)).toEqual([
      ["2010", 12_000],
      ["1200", -12_000],
    ]);
    expect(await liquid()).toBe(liquidBefore);
    expect(await openItems(marta)).toContainEqual(["Patente nautica ottobre 2026", 55_000, 43_000]);
    expect((await partyStatement(marta)).summary).toMatchObject({ receivableDueCents: 43_000, payableDueCents: 0 });

    // Paying out without saying how is refused.
    await teach(marta, ["2027-05-02"]);
    const [lesson] = await openOf(marta, "payable");
    await expect(
      alice.bookkeeping.submitOperation({
        ...acme,
        recipeId: "instructor_payment",
        input: {
          instructor: marta,
          date: "2027-05-03",
          apAllocations: [{ openItemId: lesson?.id, amountCents: 6000 }],
        },
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_METHOD_REQUIRED", status: 400 });
  });

  test("GS-23 a company's team building, invoiced and paid later by bank transfer, without a receipt", async () => {
    const company = (
      await alice.directory.createParty({
        ...acme,
        kind: "organization",
        displayName: "Velatech S.r.l.",
        vatNumber: "IT01234567890",
        tags: ["customer"],
        idempotencyKey: key(),
      })
    ).id;
    const sale = await actors.post("commercial_sale", {
      customer: company,
      date: "2027-05-10",
      description: "Team building",
      totalCents: 122_000,
      incomeAccountCode: "4110",
      dueDate: "2027-06-10",
      invoiceRef: "FT 2027/12",
      paidNow: false,
    });
    expect(await postings(sale.id)).toEqual([
      ["1210", 122_000],
      ["4110", -100_000],
      ["2030", -22_000],
    ]);
    expect(sale.summaryIt).toBe("Vendita di 1.220,00\u00a0€ a Velatech S.r.l.: Team building.");
    const customers = await alice.directory.listParties({ ...acme, tab: "customers" });
    expect(customers.find((row) => row.id === company)?.balances).toMatchObject({
      receivableDueCents: 122_000,
      receivableCommercialCents: 122_000,
      receivableInstitutionalCents: 0,
    });
    expect((await partyStatement(company)).receivables.openItems).toMatchObject([
      { description: "Team building", dueDate: "2027-06-10", openCents: 122_000 },
    ]);

    const receiptsBefore = await scalar("select count(*) from bk_receipts");
    const payment = await actors.post("member_payment", {
      party: company,
      date: "2027-06-05",
      amountCents: 122_000,
      method: "bank_transfer",
    });
    expect(await postings(payment.id)).toEqual([
      ["1010", 122_000],
      ["1210", -122_000],
    ]);
    expect(payment.receiptId).toBeNull();
    expect(await scalar("select count(*) from bk_receipts")).toBe(receiptsBefore);
    expect(await scalar("select status from bk_open_items where party_id = ?", company)).toBe("settled");
  });

  test("GS-24 outing with zero students assigned (team building) and instructor fee override", async () => {
    const operation = await actors.post("outing", {
      date: "2027-06-15",
      boat: b4,
      instructor: ivo,
      reimbursement: SCUOLA,
      reimbursementOverride: 8000,
      participants: [],
      notes: "Team building azienda",
    });
    expect(await postings(operation.id)).toEqual([
      ["5010", 8000],
      ["2010", -8000],
    ]);
    expect(
      await rows("select participant_party_ids_json from flt_boat_logs where source_operation_id = ?", operation.id),
    ).toEqual([{ participant_party_ids_json: "[]" }]);
  });

  test("GS-25 manual journal entry: owner posts, admin drafts, unbalanced rejects, void reverses", async () => {
    const balanced = {
      date: "2027-06-20",
      narration: "Giroconto manuale",
      lines: [
        { accountCode: "5050", side: "debit", amountCents: 2500 },
        { accountCode: "1000", side: "credit", amountCents: 2500 },
      ],
    };
    const draft = await sara.bookkeeping.submitOperation({
      ...acme,
      recipeId: "manual_entry",
      input: balanced,
      idempotencyKey: key(),
    });
    expect(draft.operation.status).toBe("draft");

    const posted = await actors.post("manual_entry", balanced);
    expect(await postings(posted.id)).toEqual([
      ["5050", 2500],
      ["1000", -2500],
    ]);
    await expect(
      actors.post("manual_entry", {
        ...balanced,
        lines: [
          { accountCode: "5050", side: "debit", amountCents: 2500 },
          { accountCode: "1000", side: "credit", amountCents: 2000 },
        ],
      }),
    ).rejects.toMatchObject({ code: "UNBALANCED_ENTRY" });

    expect((await voidOperation(posted.id)).status).toBe("voided");
    await alice.bookkeeping.discardDraft({ ...acme, id: draft.operation.id });
  });

  test("after the season: the books balance and every statement equals the ledger", async () => {
    expect(await scalar("select sum(amount_cents) from bk_postings")).toBe(0);
    expect(await scalar("select count(*) from bk_journal_entries where status != 'posted'")).toBe(0);
    for (const [name, partyId] of [...Object.entries(people), ["ivo", ivo]]) {
      expect((await statement(String(partyId))).netBalanceDueCents, name).toBe(
        await balance(["1200", "1210"], String(partyId)),
      );
    }
    // Entries are numbered without gaps within their fiscal year.
    const numbers = await rows<{ entry_number: number }>(
      "select entry_number from bk_journal_entries where fiscal_year = 2026 order by entry_number",
    );
    expect(numbers.map((row) => row.entry_number)).toEqual(numbers.map((_, index) => index + 1));

    const extract = await alice.bookkeeping.activityExtract({ ...acme, year: 2026 });
    expect(extract.courses).toEqual([
      { id: course, name: "Patente nautica ottobre 2026", incomeCents: 130_000, expenseCents: 0, netCents: 130_000 },
    ]);
    expect(extract.boats.find((boat) => boat.id === b4)).toMatchObject({ name: "Barca 4", expenseCents: 6000 });
  });

  test("GS-23 a course grants typed outings once, converts used ones on switch, and refunds cleanly", async () => {
    const elena = await actors.member("Elena Uscite", 2027);
    const paying = await actors.member("Piero Pagante", 2027);
    const left = (partyId = elena) => alice.courses.outingsLeft({ ...acme, partyId });
    const buckets = async (partyId = elena) =>
      (await alice.courses.outingBalances({ ...acme, partyIds: [partyId] }))[partyId] ?? [];
    const enrolment = { member: elena, course, date: "2027-05-01" };
    expect(await left()).toBe(0);
    const first = await actors.post("course_enrollment", enrolment);
    expect(await left()).toBe(5);
    expect((await buckets()).map((b) => [b.bucket, b.remaining])).toEqual([
      ["nytec", 4],
      ["clochard", 1],
    ]);
    await actors.post("course_enrollment", { ...enrolment, variant: "oltre", date: "2027-05-20" });
    expect(await left()).toBe(5);
    // The first half again, most likely by mistake: said, not refused.
    const again = { ...acme, recipeId: "course_enrollment", input: enrolment };
    expect((await alice.bookkeeping.previewOperation(again)).warnings).toEqual(["ALREADY_ENROLLED"]);

    const lesson = (participants: object[]) => ({
      date: "2027-05-05",
      boat: b1,
      instructor: ivo,
      reimbursement: SCUOLA,
      participants,
    });
    const used = await actors.post(
      "outing",
      lesson([
        { party: elena, creditBucket: "nytec", parked: true },
        { party: paying, paidCash: false },
      ]),
    );
    expect(await postings(used.id)).toEqual([
      ["1200", 500],
      ["4220", -500],
      ["1200", 7500],
      ["4030", -7500],
      ["5010", 4000],
      ["2010", -4000],
    ]);
    expect(used.summaryIt).toContain("2 a bordo, di cui 1 con un’uscita compresa nel corso");
    expect(await left()).toBe(4);

    // Switch to motor-only: revoke 3 unused nytec + 1 clochard and convert 1 used nytec at €50 face value.
    const switched = await actors.post("outing_grant_adjustment", {
      party: elena,
      date: "2027-05-06",
      course,
      removals: [
        { bucket: "nytec", revokeUnusedCount: 3, convertUsedCount: 1, unitValueCents: 5000 },
        { bucket: "clochard", revokeUnusedCount: 1, convertUsedCount: 0 },
      ],
      reason: "Cambio a patente solo motore",
    });
    expect(await postings(switched.id)).toEqual([
      ["1200", 5000],
      ["4030", -5000],
    ]);
    expect(await left()).toBe(0);
    // A used outing is charged once; voiding the switch makes it a used one again.
    const chargeUsed = () =>
      actors.post("outing_grant_adjustment", {
        party: elena,
        date: "2027-05-07",
        course,
        removals: [{ bucket: "nytec", revokeUnusedCount: 0, convertUsedCount: 1, unitValueCents: 5000 }],
        reason: "Cambio a patente solo motore",
      });
    await expect(chargeUsed()).rejects.toMatchObject({ status: 400 });
    await voidOperation(switched.id);
    expect(await left()).toBe(4);
    const charged = await chargeUsed();
    expect((await buckets())[0]).toMatchObject({ bucket: "nytec", granted: 4, used: 0, revoked: 1, remaining: 3 });
    expect(await left()).toBe(4);
    await expect(chargeUsed()).rejects.toMatchObject({ status: 400 });
    await voidOperation(charged.id);
    expect((await buckets())[0]).toMatchObject({ used: 1, revoked: 0, remaining: 3 });

    await voidOperation(used.id);
    expect(await left()).toBe(5);

    // Whoever has none left pays like everyone else.
    await expect(
      alice.bookkeeping.submitOperation({
        ...acme,
        recipeId: "outing",
        input: lesson([{ party: paying, creditBucket: "nytec" }]),
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "NO_OUTINGS_LEFT", status: 409 });

    // Voiding the enrolment that granted them takes them back.
    await voidOperation(first.id);
    expect(await left()).toBe(0);
  });

  test("GS-27 partial refund revokes credits; school project tracks external invoice #; instructor compliance persists", async () => {
    const anna = await actors.member("Anna Reso", 2027);
    await actors.post("course_enrollment", { member: anna, course, date: "2027-07-01" });
    await actors.post("member_payment", {
      party: anna,
      date: "2027-07-02",
      amountCents: 45_000,
      method: "bank_transfer",
    });
    const refundOf = (creditRevocations: { bucket: string; count: number; course?: string }[]) =>
      actors.post("member_refund", {
        party: anna,
        date: "2027-07-10",
        incomeAccountCode: "4020",
        amountCents: 20_000,
        course,
        creditRevocations,
        refundNow: false,
        reason: "Ritiro parziale corso",
      });
    // Never more than the 4 there are, in one row or spread over two.
    for (const tooMany of [
      [{ bucket: "nytec", count: 5 }],
      [
        { bucket: "nytec", count: 3, course },
        { bucket: "nytec", count: 2 },
      ],
    ]) {
      await expect(refundOf(tooMany)).rejects.toMatchObject({ status: 400 });
    }
    const refund = await refundOf([{ bucket: "nytec", count: 4, course }]);
    expect(await postings(refund.id)).toEqual([
      ["4020", 20_000],
      ["1200", -20_000],
    ]);
    expect(await alice.courses.outingsLeft({ ...acme, partyId: anna })).toBe(1);
    expect((await statement(anna)).netBalanceDueCents).toBe(-20_000);

    const school = await actors.person("Liceo Lago", { tags: ["customer"] });
    const { course: project } = await alice.courses.instantiateCourse({
      ...acme,
      templateId: null,
      code: "SCUOLA-LAGO-27",
      name: "Progetto Liceo Lago 2027",
      kind: "project",
      beneficiaryPartyId: school,
      startDate: "2027-09-01",
      defaultPriceCode: null,
      defaultPriceCents: null,
      participants: [],
    });
    await actors.post("commercial_sale", {
      customer: school,
      date: "2027-09-01",
      description: "Settimana vela scuola",
      totalCents: 100_000,
      incomeAccountCode: "4110",
      vatRateBps: "0",
      course: project.id,
      invoiceRequired: true,
      paidNow: false,
    });
    await actors.post("expense", {
      date: "2027-09-02",
      supplier: await actors.person("Ostello Lago", { tags: ["supplier"] }),
      expenseAccountCode: "5050",
      amountCents: 30_000,
      fiscalNature: "institutional",
      course: project.id,
      paidNow: false,
      notes: "Pensione istruttori",
    });
    const pending = await alice.bookkeeping.pendingInvoices(acme);
    const todo = pending.find((row) => row.partyId === school);
    expect(todo).toMatchObject({ invoiceStatus: "pending", invoiceNumber: null });
    const saved = await alice.bookkeeping.recordInvoiceNumber({
      ...acme,
      openItemId: todo?.id ?? "",
      invoiceNumber: "FT-2027/42",
    });
    expect(saved).toMatchObject({ invoiceStatus: "issued", invoiceNumber: "FT-2027/42" });
    expect((await alice.bookkeeping.pendingInvoices(acme)).some((row) => row.id === todo?.id)).toBe(false);
    const pnl = await alice.bookkeeping.books.incomeStatement({ ...acme, year: 2027, courseId: project.id });
    expect(pnl.result.totalCents).toBe(70_000);

    const updated = await alice.directory.updateInstructorCompliance({
      ...acme,
      id: ivo,
      seasonYear: 2027,
      rasdRegistered: true,
      collaborationAgreementStatus: "signed",
      trainingCardStatus: "issued",
      trainingCardMembershipId: null,
      compensationDeclarationStatus: "received",
      notes: "Tutto pronto",
    });
    expect(updated).toMatchObject({
      rasdRegistered: true,
      collaborationAgreementStatus: "signed",
      trainingCardStatus: "issued",
      compensationDeclarationStatus: "received",
    });
  });

  test("GS-24 instructor settlement nets AP < AR and collects surplus with receipt in one operation", async () => {
    const inst = await actors.member("Carlo Conguaglio", 2027, { tags: ["instructor"] });
    await actors.post("outing", {
      date: "2027-06-01",
      boat: b1,
      instructor: inst,
      reimbursement: "RIMBORSO-USCITA-2026-SCUOLA",
      participants: [],
    });
    await actors.post("boat_rental", { party: inst, boat: b4, date: "2027-06-02" });
    await actors.post("boat_rental", { party: inst, boat: b4, date: "2027-06-03" });

    const [payable] = await openOf(inst, "payable");
    const receivables = await openOf(inst, "receivable");
    expect(payable?.openCents).toBe(4000);
    expect(receivables.reduce((sum, item) => sum + item.openCents, 0)).toBe(15_000);

    await expect(
      actors.post("instructor_payment", {
        instructor: inst,
        date: "2027-06-10",
        apAllocations: [{ openItemId: payable?.id ?? "", amountCents: 4000 }],
        arNettingAllocations: receivables.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_METHOD_REQUIRED" });

    const settled = await actors.post("instructor_payment", {
      instructor: inst,
      date: "2027-06-10",
      apAllocations: [{ openItemId: payable?.id ?? "", amountCents: 4000 }],
      arNettingAllocations: receivables.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
      method: "bank_transfer",
    });
    expect(await postings(settled.id)).toEqual([
      ["2010", 4000],
      ["1200", -4000],
      ["1010", 11_000],
      ["1200", -11_000],
    ]);
    expect(settled.receiptId).toBeTruthy();
    expect(settled.summaryIt).toBe(
      "Conguaglio con Carlo Conguaglio: 110,00\u00a0€ incassati, 40,00\u00a0€ compensati con i rimborsi.",
    );
    expect((await partyStatement(inst)).summary).toMatchObject({
      receivableDueCents: 0,
      payableDueCents: 0,
      netPositionCents: 0,
    });
  });

  test("GS-26 a partner school's share: owed per student, taken back for a dropout, paid by invoice", async () => {
    const year = 2028;
    const partner = await actors.person("Scuola Nautica Partner", { tags: ["supplier"] });
    await alice.bookkeeping.createPrice({
      ...acme,
      defaultAccountCode: "4020",
      tags: ["corso", "patente"],
      code: "PAT-2028-PARTNER",
      name: "Patente 2028 con scuola partner",
      grossAmountCents: 70_000,
      validFrom: `${year}-01-01`,
      shares: { [partner]: 25_000 },
    });
    const name = "Patente nautica 2028";
    const { id: course } = await alice.courses.saveCourse({
      ...acme,
      code: "PAT-2028",
      name,
      defaultPriceCode: "PAT-2028-PARTNER",
    });
    const enrol = async (name: string, extra: object = {}) => {
      const member = await actors.member(name, year);
      const enrolment = { member, course, date: `${year}-02-01`, ...extra };
      return { member, operation: await actors.post("course_enrollment", enrolment) };
    };
    const sofia = await enrol("Sofia Partner");
    await enrol("Tito Ritirato");
    // The discount is the club's: the partner is owed the same.
    const uma = await enrol("Uma Sconto", { overrideAmount: 60_000, overrideReason: "Convenzione" });

    expect(await postings(sofia.operation.id)).toEqual([
      ["1200", 70_000],
      ["4020", -70_000],
      ["5070", 25_000],
      ["2020", -25_000],
    ]);
    const owed = (student: string, open = 25_000) => [`${name} – ${student}`, 25_000, open];
    expect(await openItems(partner)).toEqual([owed("Sofia Partner"), owed("Tito Ritirato"), owed("Uma Sconto")]);

    // Uma never paid and never came: voiding her enrolment takes both sides back.
    await voidOperation(uma.operation.id);
    // Tito dropped out, and what he owes is settled apart: only the partner's part is taken back.
    const dropout = await actors.post("supplier_reduction", {
      supplier: partner,
      date: `${year}-03-01`,
      reductions: [{ openItemId: await itemId(partner, `${name} – Tito Ritirato`), amountCents: 25_000 }],
      reason: "Ritirato",
    });
    expect(await postings(dropout.id)).toEqual([
      ["2020", 25_000],
      ["5070", -25_000],
    ]);
    expect(dropout.summaryIt).toBe("250,00\u00a0€ in meno da pagare a Scuola Nautica Partner: Ritirato.");
    expect(await openItems(partner)).toEqual([owed("Sofia Partner"), owed("Tito Ritirato", 0)]);

    await actors.post("supplier_payment", {
      supplier: partner,
      date: `${year}-04-01`,
      apAllocations: [{ openItemId: await itemId(partner, `${name} – Sofia Partner`), amountCents: 25_000 }],
      method: "bank_transfer",
      externalRef: "FT 7",
    });
    expect(await balance(["2020"], partner)).toBe(0);
    // Paid for: the enrolment cannot be voided from under the payment.
    await expect(voidOperation(sofia.operation.id)).rejects.toMatchObject({ code: "DOWNSTREAM_ALLOCATIONS" });

    const extract = await alice.bookkeeping.activityExtract({ ...acme, year });
    expect(extract.courses).toMatchObject([{ id: course, incomeCents: 140_000, expenseCents: 25_000 }]);
    const cash = await alice.bookkeeping.rendiconto({ ...acme, year });
    expect(cash.outflows).toMatchObject([{ accountCode: "5070", totalCents: 25_000 }]);
    expect(cash.tieOut?.ok).toBe(true);
  });

  test("every party's statement and directory row equal the raw sums of its postings", async () => {
    const listed = new Map(
      (await alice.directory.listParties({ ...acme, includeArchived: true })).map((row) => [row.id, row.balances]),
    );
    const parties = await rows<{ id: string }>("select id from dir_parties where organization_id = 'org_acme'");
    expect(listed.size).toBe(parties.length);
    for (const { id } of parties) {
      const { summary, receivables } = await partyStatement(id);
      const open = receivables.openItems.reduce((total, item) => total + item.openCents, 0);
      expect(summary.receivableInstitutionalCents, id).toBe(await balance(["1200"], id));
      expect(summary.receivableCommercialCents, id).toBe(await balance(["1210"], id));
      expect(summary.receivableDueCents, id).toBe(open - receivables.unallocatedCreditCents);
      for (const code of ["2010", "2020", "2040"]) {
        expect(summary.payableByAccount[code], `${id} ${code}`).toBe(0 - (await balance([code], id)));
      }
      expect(summary.depositsHeldCents, id).toBe(0 - (await balance(["2050"], id)));
      expect(summary.netPositionCents, id).toBe(summary.receivableDueCents - summary.payableDueCents);
      expect(listed.get(id), id).toMatchObject({
        receivableDueCents: summary.receivableDueCents,
        payableDueCents: summary.payableDueCents,
        depositsHeldCents: summary.depositsHeldCents,
        netPositionCents: summary.netPositionCents,
      });
    }
  });
});
