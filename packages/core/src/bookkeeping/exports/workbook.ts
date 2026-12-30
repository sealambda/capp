import type { computeAging, computeBalanceSheet, computeIncomeStatement, computeTrialBalance } from "../books.ts";
import type { RendicontoRow } from "../statements.ts";
import type { Sheet } from "./xlsx.ts";

// The sheets of the accountant's workbook, from the reports the books already compute. Headers
// are Italian whatever the user's language: like receipts, these are Italian fiscal documents
// for an Italian accountant (see ARCHITECTURE.md, "Italian documents").

export const WORKBOOK_SHEETS = [
  "Rendiconto_Cassa",
  "Prima_Nota_Cassa",
  "Conto_Economico",
  "Stato_Patrimoniale",
  "Bilancio_Verifica",
  "Libro_Giornale",
  "Partite_Aperte",
  "Registro_IVA_Minori",
] as const;
export type WorkbookSheet = (typeof WORKBOOK_SHEETS)[number];

const TOTAL = "Totale";

/** Cash-basis rendiconto: inflows positive, outflows negative, so the total is the net cash flow. */
export function rendicontoSheet(report: { inflows: RendicontoRow[]; outflows: RendicontoRow[] }): Sheet {
  const row = (section: string, sign: 1 | -1) => (line: RendicontoRow) => [
    section,
    line.group,
    line.accountCode,
    line.accountName,
    sign * line.institutionalCents,
    sign * line.commercialCents,
    sign * line.otherCents,
    sign * line.totalCents,
  ];
  return {
    name: "Rendiconto_Cassa",
    columns: [
      { header: "Sezione", kind: "text", width: 12 },
      { header: "Gruppo", kind: "text", width: 22 },
      { header: "Conto", kind: "text", width: 10 },
      { header: "Descrizione", kind: "text", width: 40 },
      { header: "Istituzionale", kind: "money" },
      { header: "Commerciale", kind: "money" },
      { header: "Altro", kind: "money" },
      { header: "Totale", kind: "money" },
    ],
    rows: [...report.inflows.map(row("Entrate", 1)), ...report.outflows.map(row("Uscite", -1))],
    totals: TOTAL,
  };
}

export interface CashMovementLine {
  entryDate: string;
  entry: string;
  accountCode: string;
  accountName: string;
  narration: string;
  party: string | null;
  externalRef: string | null;
  fiscalNature: string;
  amountCents: number;
}

/** Chronological cash/bank/POS movements (Prima Nota) with running balance. */
export function cashLedgerSheet(openingLiquidCents: number, lines: CashMovementLine[]): Sheet {
  let balance = openingLiquidCents;
  const rows = lines.map((line) => {
    balance += line.amountCents;
    return [
      line.entryDate,
      line.entry,
      line.accountCode,
      line.accountName,
      line.narration,
      line.party,
      line.externalRef,
      line.fiscalNature === "institutional" ? "Istituzionale" : line.fiscalNature === "commercial" ? "Commerciale" : "",
      line.amountCents > 0 ? line.amountCents : null,
      line.amountCents < 0 ? -line.amountCents : null,
      balance,
    ];
  });
  return {
    name: "Prima_Nota_Cassa",
    columns: [
      { header: "Data", kind: "date", width: 12 },
      { header: "Registrazione", kind: "text", width: 14 },
      { header: "Conto", kind: "text", width: 10 },
      { header: "Descrizione conto", kind: "text", width: 24 },
      { header: "Operazione", kind: "text", width: 46 },
      { header: "Controparte", kind: "text", width: 26 },
      { header: "Riferimento", kind: "text", width: 16 },
      { header: "Natura", kind: "text", width: 14 },
      { header: "Entrata", kind: "money" },
      { header: "Uscita", kind: "money" },
      { header: "Saldo progressivo", kind: "money" },
    ],
    rows,
    totals: TOTAL,
  };
}

/** Income positive, expenses negative: the total is the period's result. */
export function incomeStatementSheet(report: ReturnType<typeof computeIncomeStatement>): Sheet {
  const row = (section: string, sign: 1 | -1) => (line: (typeof report.income.lines)[number]) => [
    section,
    line.code,
    line.name,
    sign * line.institutionalCents,
    sign * line.commercialCents,
    sign * line.totalCents,
  ];
  return {
    name: "Conto_Economico",
    columns: [
      { header: "Sezione", kind: "text", width: 12 },
      { header: "Conto", kind: "text", width: 10 },
      { header: "Descrizione", kind: "text", width: 40 },
      { header: "Istituzionale", kind: "money" },
      { header: "Commerciale", kind: "money" },
      { header: "Totale", kind: "money" },
    ],
    rows: [...report.income.lines.map(row("Proventi", 1)), ...report.expense.lines.map(row("Oneri", -1))],
    totals: "Risultato",
  };
}

export function balanceSheetSheet(report: ReturnType<typeof computeBalanceSheet>): Sheet {
  const left = report.assets.lines.map((line) => ["Attività", line.code, line.name, line.balanceCents, null]);
  const right = [...report.liabilities.lines, ...report.equity.lines].map((line) => [
    line.type === "liability" ? "Passività" : "Patrimonio netto",
    line.code,
    line.name,
    null,
    line.balanceCents,
  ]);
  return {
    name: "Stato_Patrimoniale",
    columns: [
      { header: "Sezione", kind: "text", width: 18 },
      { header: "Conto", kind: "text", width: 10 },
      { header: "Descrizione", kind: "text", width: 40 },
      { header: "Attività", kind: "money" },
      { header: "Passività e netto", kind: "money" },
    ],
    rows: [
      ...left,
      ...right,
      ["Patrimonio netto", "", "Risultato esercizi precedenti", null, report.priorYearsResultCents],
      ["Patrimonio netto", "", "Risultato dell'esercizio", null, report.currentResultCents],
    ],
    totals: TOTAL,
  };
}

export function trialBalanceSheet(report: ReturnType<typeof computeTrialBalance>): Sheet {
  return {
    name: "Bilancio_Verifica",
    columns: [
      { header: "Conto", kind: "text", width: 10 },
      { header: "Descrizione", kind: "text", width: 40 },
      { header: "Saldo iniziale", kind: "money" },
      { header: "Dare", kind: "money" },
      { header: "Avere", kind: "money" },
      { header: "Saldo finale", kind: "money" },
    ],
    rows: [
      ...report.lines.map((line) => [
        line.code,
        line.name,
        line.openingCents,
        line.debitCents,
        line.creditCents,
        line.closingCents,
      ]),
      ...(report.priorYearsCents
        ? [["", "Risultato esercizi precedenti", report.priorYearsCents, null, null, report.priorYearsCents]]
        : []),
    ],
    totals: TOTAL,
  };
}

export interface JournalLine {
  entryDate: string;
  entry: string;
  narration: string;
  accountCode: string;
  accountName: string;
  party: string | null;
  externalRef: string | null;
  amountCents: number;
}

export function journalSheet(lines: JournalLine[]): Sheet {
  return {
    name: "Libro_Giornale",
    columns: [
      { header: "Data", kind: "date", width: 12 },
      { header: "Registrazione", kind: "text", width: 14 },
      { header: "Operazione", kind: "text", width: 50 },
      { header: "Conto", kind: "text", width: 10 },
      { header: "Descrizione conto", kind: "text", width: 36 },
      { header: "Controparte", kind: "text", width: 26 },
      { header: "Riferimento", kind: "text", width: 16 },
      { header: "Dare", kind: "money" },
      { header: "Avere", kind: "money" },
    ],
    rows: lines.map((line) => [
      line.entryDate,
      line.entry,
      line.narration,
      line.accountCode,
      line.accountName,
      line.party,
      line.externalRef,
      line.amountCents > 0 ? line.amountCents : null,
      line.amountCents < 0 ? -line.amountCents : null,
    ]),
    totals: TOTAL,
  };
}

const BUCKETS: Record<string, string> = {
  not_due: "Non scaduto",
  days_0_30: "0–30 giorni",
  days_31_60: "31–60 giorni",
  days_61_90: "61–90 giorni",
  days_over_90: "Oltre 90 giorni",
};

export function openItemsSheet(report: {
  items: (ReturnType<typeof computeAging>["items"][number] & { partyName: string })[];
}): Sheet {
  return {
    name: "Partite_Aperte",
    columns: [
      { header: "Tipo", kind: "text", width: 10 },
      { header: "Controparte", kind: "text", width: 28 },
      { header: "Data", kind: "date", width: 12 },
      { header: "Scadenza", kind: "date", width: 12 },
      { header: "Descrizione", kind: "text", width: 40 },
      { header: "Importo", kind: "money" },
      { header: "Residuo", kind: "money" },
      { header: "Giorni di ritardo", kind: "number", width: 10 },
      { header: "Fascia", kind: "text", width: 16 },
    ],
    rows: report.items.map((item) => [
      item.direction === "receivable" ? "Credito" : "Debito",
      item.partyName,
      item.itemDate,
      item.dueDate,
      item.description,
      item.originalAmountCents,
      item.openCents,
      item.daysPastDue,
      BUCKETS[item.bucket] ?? item.bucket,
    ]),
  };
}

/** By quarter, as the tax is paid: half of each month, rounded on its own, would not add up to it. */
export function vatRegisterSheet(report: {
  quarters: { label: string; imponibileCents: number; ivaIncassataCents: number; ivaDovutaForfaitCents: number }[];
}): Sheet {
  return {
    name: "Registro_IVA_Minori",
    columns: [
      { header: "Trimestre", kind: "text", width: 10 },
      { header: "Imponibile", kind: "money" },
      { header: "IVA incassata", kind: "money" },
      { header: "IVA dovuta (forfait 50%)", kind: "money", width: 22 },
    ],
    rows: report.quarters.map((quarter) => [
      quarter.label,
      quarter.imponibileCents,
      quarter.ivaIncassataCents,
      quarter.ivaDovutaForfaitCents,
    ]),
    totals: TOTAL,
  };
}

/** The address book with every party's balances, as filtered on screen. */
export function partiesSheet(
  rows: {
    displayName: string;
    kind: string;
    tags: string[];
    email: string | null;
    phone: string | null;
    vatNumber: string | null;
    membership: { seasonYear: number; cardType: string; cardTypes?: string[]; current: boolean } | null;
    balances: {
      receivableDueCents: number;
      payableDueCents: number;
      netPositionCents: number;
      depositsHeldCents: number;
    };
  }[],
): Sheet {
  return {
    name: "Rubrica_Saldi",
    columns: [
      { header: "Nome / Ragione sociale", kind: "text", width: 32 },
      { header: "Tipo", kind: "text", width: 12 },
      { header: "Ruoli", kind: "text", width: 24 },
      { header: "Tessera", kind: "text", width: 18 },
      { header: "Email", kind: "text", width: 28 },
      { header: "Telefono", kind: "text", width: 16 },
      { header: "Partita IVA", kind: "text", width: 16 },
      { header: "Ci deve", kind: "money" },
      { header: "Dobbiamo", kind: "money" },
      { header: "Saldo netto", kind: "money" },
      { header: "Cauzioni", kind: "money" },
    ],
    rows: rows.map((row) => [
      row.displayName,
      row.kind === "organization" ? "Azienda" : "Persona",
      row.tags.join(", "),
      row.membership
        ? `${(row.membership.cardTypes ?? [row.membership.cardType]).join(" + ")} ${row.membership.seasonYear}${row.membership.current ? "" : " (scaduta)"}`
        : null,
      row.email,
      row.phone,
      row.vatNumber,
      row.balances.receivableDueCents,
      row.balances.payableDueCents,
      row.balances.netPositionCents,
      row.balances.depositsHeldCents,
    ]),
    totals: TOTAL,
  };
}
