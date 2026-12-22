import { describe, expect, test } from "vitest";
import { accounts, createLedger } from "../fixtures.ts";
import type { Account } from "../types.ts";
import { beancountName, toBeancount } from "./beancount.ts";
import { checkBeancount, readXlsx } from "./checks.ts";
import { buildXlsx, columnName, dateSerial } from "./xlsx.ts";

describe("xlsx", () => {
  test("money as euros, dates as dates, a SUM total, a frozen and filterable header", () => {
    const bytes = buildXlsx([
      {
        name: "Prova",
        columns: [
          { header: "Data", kind: "date" },
          { header: "Voce & note", kind: "text" },
          { header: "Importo", kind: "money" },
        ],
        rows: [
          ["2026-06-10", "Uscita <B1>", 5000],
          ["2026-06-11", null, -1250],
        ],
        totals: "Totale",
      },
    ]);
    const { names, sheets, text } = readXlsx(bytes);
    expect(names).toEqual(["Prova"]);
    const [sheet] = sheets;
    expect(sheet?.cells.get("A1")).toMatchObject({ type: "inlineStr", value: "Data" });
    expect(sheet?.cells.get("A2")).toMatchObject({ type: null, style: "2", value: String(dateSerial("2026-06-10")) });
    expect(sheet?.cells.get("B2")?.value).toBe("Uscita &lt;B1&gt;");
    expect(sheet?.cells.has("B3")).toBe(false);
    expect(sheet?.cells.get("C2")).toMatchObject({ type: null, style: "1", value: "50.00" });
    expect(sheet?.cells.get("C3")?.value).toBe("-12.50");
    expect(sheet?.cells.get("C4")).toMatchObject({ formula: "SUM(C2:C3)", value: "37.50" });
    expect(sheet?.xml).toContain('state="frozen"');
    expect(sheet?.xml).toContain('<autoFilter ref="A1:C3"/>');
    // Element order the schema requires.
    expect(sheet?.xml.indexOf("<sheetViews>")).toBeLessThan(sheet?.xml.indexOf("<cols>") ?? 0);
    expect(sheet?.xml.indexOf("</sheetData>")).toBeLessThan(sheet?.xml.indexOf("<autoFilter") ?? 0);
    expect(text("xl/styles.xml")).toContain('numFmtId="164"');
    expect(text("xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
    // The same input gives the same bytes.
    expect(buildXlsx([{ name: "A", columns: [{ header: "x", kind: "text" }], rows: [] }])).toEqual(
      buildXlsx([{ name: "A", columns: [{ header: "x", kind: "text" }], rows: [] }]),
    );
  });

  test("a sheet without rows totals zero, with no formula pointing at itself", () => {
    const columns = [{ header: "Importo", kind: "money" as const }];
    const [sheet] = readXlsx(buildXlsx([{ name: "Vuoto", columns, rows: [], totals: "Totale" }])).sheets;
    expect(sheet?.cells.get("A2")).toMatchObject({ formula: null, value: "0" });
  });

  test("a sheet without columns has no filter, rather than one over a range that does not exist", () => {
    const [sheet] = readXlsx(buildXlsx([{ name: "Vuoto", columns: [], rows: [] }])).sheets;
    expect(sheet?.xml).not.toContain("autoFilter");
  });

  test("column letters, the date epoch, and sheet names that must stay unique", () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
    expect(dateSerial("1900-03-01")).toBe(61);
    expect(dateSerial("2026-01-01")).toBe(46023);
    const sheet = { columns: [{ header: "x", kind: "text" as const }], rows: [] };
    expect(() =>
      buildXlsx([
        { name: "Uno", ...sheet },
        { name: "Uno", ...sheet },
      ]),
    ).toThrow();
    expect(readXlsx(buildXlsx([{ name: "a/b:c".padEnd(40, "x"), ...sheet }])).names[0]).toHaveLength(31);
  });
});

describe("beancount", () => {
  const ledger = createLedger();
  ledger.post("tesseramento", {
    member: "pty_anna",
    date: "2026-01-15",
    seasonYear: 2026,
    cards: ["CLUB", "UISP"],
    paidNow: true,
    paymentMethod: "cash",
  });
  ledger.post("noleggio_barca", {
    party: "pty_carla",
    boat: "bot_4",
    date: "2026-07-05",
    depositCents: 20_000,
    depositMethod: "bank_transfer",
  });
  ledger.post("incasso_socio", { party: "pty_carla", date: "2027-02-01", amountCents: 18_300, method: "cash" });
  const entries = (from: string, to: string) => {
    const byEntry = new Map<string, typeof ledger.postings>();
    for (const posting of ledger.postings.filter((row) => row.entryDate >= from && row.entryDate <= to)) {
      byEntry.set(posting.journalEntryId, [...(byEntry.get(posting.journalEntryId) ?? []), posting]);
    }
    return [...byEntry.values()].map((postings, index) => ({
      fiscalYear: Number(from.slice(0, 4)),
      entryNumber: index + 1,
      entryDate: postings[0]?.entryDate ?? from,
      operationId: postings[0]?.operationId ?? "",
      narration: `Operazione "${index + 1}"`,
      postings: postings.map((posting) => ({
        accountId: posting.accountId,
        amountCents: posting.amountCents,
        party: posting.partyId,
        externalRef: null,
      })),
    }));
  };
  const opening = (before: string) =>
    accounts.map((account) => ({
      accountId: account.id,
      sumCents: ledger.postings
        .filter((row) => row.accountId === account.id && row.entryDate < before)
        .reduce((total, row) => total + row.amountCents, 0),
    }));
  const year = (from: string, to: string) =>
    toBeancount({
      title: "ASD Prova",
      currency: "EUR",
      from,
      to,
      accounts,
      opening: opening(from),
      entries: entries(from, to),
    });

  test("every account opened, every transaction balanced, closing balances asserted", () => {
    const y2026 = year("2026-01-01", "2026-12-31");
    expect(checkBeancount(y2026)).toEqual([]);
    expect(y2026).toContain("2026-01-01 open Assets:Liquidita:Cassa EUR");
    expect(y2026).toContain("2026-01-15 * \"Operazione '1'\"");
    expect(y2026).toContain('    party: "pty_anna"');
    expect(y2026).toContain("2027-01-01 balance Assets:Liquidita:Cassa  50.00 EUR");
    expect(y2026).toContain("2027-01-01 balance Liabilities:Depositi:Cauzioni  -200.00 EUR");
    expect(y2026).not.toContain("Saldi di apertura");
  });

  test("a later year opens with the balances carried over, and the same books give the same text", () => {
    const y2027 = year("2027-01-01", "2027-12-31");
    expect(checkBeancount(y2027)).toEqual([]);
    expect(y2027).toContain('2027-01-01 * "Saldi di apertura"');
    expect(y2027).toContain("  Assets:Crediti:Clienti  183.00 EUR");
    expect(y2027).toContain("2028-01-01 balance Assets:Crediti:Clienti  0.00 EUR");
    expect(year("2027-01-01", "2027-12-31")).toBe(y2027);
  });

  test("accounts without a valid name get one from their code", () => {
    const custom = { type: "expense", code: "5099", beancountName: null } as Pick<
      Account,
      "type" | "code" | "beancountName"
    >;
    expect(beancountName(custom)).toBe("Expenses:Conto-5099");
    expect(beancountName({ ...custom, beancountName: "expenses:lowercase" })).toBe("Expenses:Conto-5099");
    for (const account of accounts)
      expect(checkBeancount(`2026-01-01 open ${beancountName(account)} EUR\n`)).toEqual([]);
  });
});
