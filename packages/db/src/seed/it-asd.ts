import type { SeedAccount, SeedPrice } from "./types.ts";

// Italian ASD (L. 398/1991) jurisdiction preset: chart of accounts, federations and card prices.

const BEANCOUNT_NAMES: Record<string, string> = {
  "1000": "Assets:Liquidita:Cassa",
  "1010": "Assets:Liquidita:Banca",
  "1030": "Assets:Liquidita:POS",
  "1200": "Assets:Crediti:Soci",
  "1210": "Assets:Crediti:Clienti",
  "1300": "Assets:Erario:IVA-Credito",
  "2010": "Liabilities:Debiti:Istruttori",
  "2020": "Liabilities:Debiti:Fornitori",
  "2030": "Liabilities:Erario:IVA-Debito",
  "2040": "Liabilities:Debiti:Enti-Affilianti",
  "2050": "Liabilities:Depositi:Cauzioni",
  "3000": "Equity:Fondo-Comune",
  "4010": "Income:Istituzionale:Quote-Associative",
  "4020": "Income:Istituzionale:Corsi-Patente",
  "4030": "Income:Istituzionale:Uscite-Corsi-Vela",
  "4040": "Income:Istituzionale:Noleggi-Soci",
  "4220": "Income:Istituzionale:Proventi-Vari",
  "4110": "Income:Commerciale:Uscite-Noleggi",
  "4120": "Income:Commerciale:Sponsorizzazioni",
  "5010": "Expenses:Attivita:Rimborsi-Istruttori",
  "5020": "Expenses:Attivita:Personale",
  "5030": "Expenses:Attivita:Affiliazioni-Assicurazioni",
  "5040": "Expenses:Attivita:Manutenzione-Barche",
  "5050": "Expenses:Generali:Sede-Utenze",
  "5060": "Expenses:Generali:Commissioni",
  "5070": "Expenses:Attivita:Servizi-Partner",
  "5090": "Expenses:Generali:Perdite-Crediti",
};

const account = (
  code: string,
  name: string,
  type: SeedAccount["type"],
  reportGroup: string,
  extra: Partial<SeedAccount> = {},
): SeedAccount => ({
  code,
  name,
  type,
  reportGroup,
  beancountName: BEANCOUNT_NAMES[code] ?? null,
  ...extra,
});
const institutional = { defaultFiscalNature: "institutional" } as const;
const commercial = { defaultFiscalNature: "commercial" } as const;

export const itAsdAccounts: SeedAccount[] = [
  account("1000", "Cassa contanti", "asset", "liquidita", { isLiquid: true }),
  account("1010", "Banca c/c", "asset", "liquidita", { isLiquid: true }),
  account("1030", "Transitorio POS / App", "asset", "liquidita", { isLiquid: true }),
  account("1200", "Crediti verso soci", "asset", "crediti", { subledgerKind: "ar", ...institutional }),
  account("1210", "Crediti verso clienti commerciali", "asset", "crediti", { subledgerKind: "ar", ...commercial }),
  account("1300", "IVA a credito", "asset", "erario"),
  account("2010", "Debiti verso istruttori e volontari", "liability", "debiti", { subledgerKind: "ap" }),
  account("2020", "Debiti verso fornitori", "liability", "debiti", { subledgerKind: "ap" }),
  account("2030", "IVA a debito", "liability", "erario", commercial),
  account("2040", "Debiti verso enti affilianti", "liability", "partite_di_giro", { subledgerKind: "ap" }),
  account("2050", "Depositi cauzionali ricevuti", "liability", "partite_di_giro", { subledgerKind: "deposit" }),
  account("3000", "Fondo comune / Risultati portati a nuovo", "equity", "patrimonio"),
  account("4010", "Quote associative", "income", "entrate_istituzionali", institutional),
  account("4020", "Corrispettivi corsi patente", "income", "entrate_istituzionali", institutional),
  account("4030", "Corrispettivi uscite e corsi vela", "income", "entrate_istituzionali", institutional),
  account("4040", "Corrispettivi noleggio barche soci", "income", "entrate_istituzionali", institutional),
  account("4220", "Proventi vari e rimborsi danni", "income", "entrate_istituzionali", institutional),
  account("4110", "Ricavi commerciali (uscite/noleggi terzi)", "income", "entrate_commerciali", commercial),
  account("4120", "Ricavi commerciali (sponsorizzazioni/pubblicità)", "income", "entrate_commerciali", commercial),
  account("5010", "Rimborsi istruttori e volontari", "expense", "uscite_attivita", institutional),
  account("5020", "Personale dipendente e contributi", "expense", "uscite_attivita", institutional),
  account("5030", "Affiliazioni e assicurazioni", "expense", "uscite_attivita", institutional),
  account("5040", "Manutenzione, ormeggi e materiali barche", "expense", "uscite_attivita", institutional),
  account("5050", "Sede, utenze e spese amministrative", "expense", "uscite_generali", institutional),
  account("5060", "Commissioni bancarie e POS", "expense", "uscite_generali", institutional),
  account("5070", "Servizi di scuole e fornitori partner", "expense", "uscite_attivita", institutional),
  account("5090", "Perdite su crediti", "expense", "uscite_generali", institutional),
];

export const itAsdBaseCardTypes = [
  {
    code: "CLUB",
    name: "Quota associativa",
    description: "Quota associativa annuale",
    isBase: true,
    requiresMedicalCert: false,
    federationPartyCode: null,
    periodEndMonth: 12,
    periodEndDay: 31,
    graceDays: 0,
    sortOrder: 0,
  },
];

const card = { tags: ["tessera"], defaultAccountCode: "4010" };
const cardIssuance = { tags: ["emissione-tessera"], defaultAccountCode: "5030", payableAccountCode: "2040" };

/** Italian sailing school starter pack: federations, card types, and 2026 card prices. */
export const itSailingCardPrices2026: SeedPrice[] = [
  {
    ...card,
    code: "TESSERA-CLUB-2026",
    name: "Tessera Club 2026",
    conditions: { cardType: "CLUB" },
    grossAmountCents: 2000,
  },
  {
    ...card,
    code: "TESSERA-UISP-2026",
    name: "Tessera UISP 2026",
    conditions: { cardType: "UISP" },
    grossAmountCents: 3000,
  },
  {
    ...card,
    code: "TESSERA-FIV-2026",
    name: "Tessera FIV 2026",
    conditions: { cardType: "FIV" },
    grossAmountCents: 3000,
  },
  {
    ...card,
    code: "TESSERA-FORMAZIONE-2026",
    name: "Card formazione 2026",
    conditions: { cardType: "FORMAZIONE" },
    grossAmountCents: 1000,
  },
  {
    ...cardIssuance,
    code: "EMISSIONE-UISP-SOCIO-2026",
    name: "Emissione UISP socio",
    conditions: { federation: "UISP" },
    grossAmountCents: 800,
  },
  {
    ...cardIssuance,
    code: "EMISSIONE-UISP-D-2026",
    name: "Emissione UISP D (istruttore)",
    conditions: { federation: "UISP" },
    grossAmountCents: 2000,
  },
  {
    ...cardIssuance,
    code: "EMISSIONE-FIV-2026",
    name: "Emissione FIV",
    conditions: { federation: "FIV" },
    grossAmountCents: 2600,
  },
];

export const itSailingFederations = [
  { code: "UISP", displayName: "UISP" },
  { code: "FIV", displayName: "Federazione Italiana Vela" },
];

export const itSailingCardTypes = [
  {
    code: "CLUB",
    name: "Club",
    description: "Quota associativa base",
    isBase: true,
    requiresMedicalCert: false,
    federationPartyCode: null,
    periodEndMonth: 8,
    periodEndDay: 31,
    graceDays: 0,
    sortOrder: 0,
  },
  {
    code: "UISP",
    name: "UISP",
    description: "Per corsi, uscite e crociere",
    isBase: false,
    requiresMedicalCert: true,
    federationPartyCode: "UISP",
    periodEndMonth: 8,
    periodEndDay: 31,
    graceDays: 0,
    sortOrder: 1,
  },
  {
    code: "FIV",
    name: "FIV",
    description: "Per le regate",
    isBase: false,
    requiresMedicalCert: true,
    federationPartyCode: "FIV",
    periodEndMonth: 12,
    periodEndDay: 31,
    graceDays: 31,
    sortOrder: 2,
  },
  {
    code: "FORMAZIONE",
    name: "Card formazione",
    description: "Card formazione annuale istruttori",
    isBase: false,
    requiresMedicalCert: false,
    requestable: false,
    federationPartyCode: null,
    periodEndMonth: 12,
    periodEndDay: 31,
    graceDays: 0,
    sortOrder: 3,
  },
];

export const defaultConsentPurposes = [
  {
    code: "newsletter",
    name: "Newsletter e novità del club",
    description: "Novità della stagione, eventi e avvisi del club via email",
    channel: "email" as const,
    showOnJoinForm: true,
    showInPortal: true,
    sortOrder: 10,
  },
  {
    code: "course_offers",
    name: "Offerte e promozioni sui corsi",
    description: "Inviti ai prossimi corsi, stage e attività del club",
    channel: "email" as const,
    showOnJoinForm: true,
    showInPortal: true,
    sortOrder: 20,
  },
  {
    code: "photo_video",
    name: "Foto e video",
    description: "Uso di foto e video di corsi e attività sui canali del club",
    channel: "media" as const,
    showOnJoinForm: true,
    showInPortal: true,
    sortOrder: 30,
  },
];
