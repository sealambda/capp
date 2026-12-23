import type { JurisdictionModule } from "../types.ts";

/**
 * Italian ASD (Associazione Sportiva Dilettantistica) under L. 398/1991:
 * - Art. 49 D.Lgs. 231/2007: cash payments up to € 999.99
 * - RASD: collaborator reimbursement threshold € 400 / month (triggers warning)
 * - L. 398/1991: € 400,000 commercial proceeds ceiling
 * - DM 28/03/2007: prescribed Italian receipt legends
 */
export const IT_ASD_MODULE: JurisdictionModule = {
  id: "it-asd",
  currency: "EUR",
  timeZone: "Europe/Rome",
  fiscalYearStartMonth: 1,
  tags: ["it-asd", "regime-398", "bollo-exempt"],
  cashLimitCents: 99_999,
  collaboratorMonthlyCapCents: 40_000,
  commercialCeilingCents: 40_000_000,
  receipt: {
    advanceLine: "Acconto su quote e attività",
    fiscalLegend:
      "Operazione fuori campo IVA ai sensi dell'art. 4, c. 4, D.P.R. 633/1972 – proroga al 01/01/2036 ex D.Lgs. 186/2025",
    bolloLegend: "Esente da imposta di bollo in modo assoluto ai sensi dell'art. 27-bis, Tabella B, D.P.R. 642/1972",
    paymentPrefix: "Modalità di pagamento",
    traceableLabel: "pagamento tracciabile",
    nonTraceableLabel: "non detraibile ai fini IRPEF",
    methodLabels: {
      cash: "Contanti",
      bank_transfer: "Bonifico bancario",
      check: "Assegno",
      pos_card: "Carta di pagamento (POS)",
      satispay: "Satispay",
      stripe: "Carta di pagamento online",
    },
  },
};

/** Account code mapping for L. 398/1991 Registro IVA minori. */
export const IT_IVA_MINORI_CATEGORY: Record<string, "imponibile" | "iva"> = {
  "2030": "iva",
  "4110": "imponibile",
  "4120": "imponibile",
};
