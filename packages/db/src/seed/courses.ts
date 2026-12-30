import type { SeedPrice } from "./types.ts";

// Italian sailing starter pack: sample course templates (with variants as tenant data), sample
// instances, and 2026 prices.

const licence = { tags: ["corso", "patente"], defaultAccountCode: "4020" };
const sailing = { tags: ["corso", "vela"], defaultAccountCode: "4030" };

export const coursePrices2026: SeedPrice[] = [
  // The licence is paid in two halves: the first is the same for everyone, the second depends on what
  // each student decides a few weeks later. Placeholder amounts, like every price here.
  { ...licence, code: "PAT-2026-PRIMA", name: "Patente nautica 2026, prima metà", grossAmountCents: 45000 },
  {
    ...licence,
    code: "PAT-2026-ENTRO",
    name: "Patente nautica 2026, seconda metà entro 12 miglia",
    grossAmountCents: 25000,
  },
  {
    ...licence,
    code: "PAT-2026-OLTRE",
    name: "Patente nautica 2026, seconda metà oltre 12 miglia",
    grossAmountCents: 55000,
  },
  // Sailing courses
  { ...sailing, code: "VELA-BASE-2026", name: "Corso vela base 2026", grossAmountCents: 25000 },
  { ...sailing, code: "VELA-PERF-2026", name: "Corso vela perfezionamento 2026", grossAmountCents: 30000 },
  { ...sailing, code: "VELA-AVANZATO-2026-G1", name: "Corso avanzato 2026, giornate 1–3", grossAmountCents: 8000 },
  { ...sailing, code: "VELA-AVANZATO-2026-G4", name: "Corso avanzato 2026, dalla 4ª giornata", grossAmountCents: 5000 },
  {
    ...sailing,
    code: "VELA-SPINNAKER-2026",
    name: "Corso spinnaker 2026, soci",
    conditions: { role: "member" },
    grossAmountCents: 20000,
  },
  {
    ...sailing,
    code: "VELA-SPINNAKER-2026-IST",
    name: "Corso spinnaker 2026, istruttori",
    conditions: { role: "instructor" },
    grossAmountCents: 10000,
  },
];

export const sampleCourseTemplates = [
  {
    code: "PATENTE",
    name: "Patente nautica",
    defaultPriceCode: "PAT-2026-PRIMA",
    defaultAccountCode: "4020",
    includedOutings: 5,
    outingGrants: [
      { bucket: "nytec", count: 4, faceValueCents: 5000 },
      { bucket: "clochard", count: 1, faceValueCents: 7500 },
    ],
    variants: [
      { code: "entro", name: "Seconda metà, entro 12 miglia", priceCode: "PAT-2026-ENTRO" },
      { code: "oltre", name: "Seconda metà, oltre 12 miglia", priceCode: "PAT-2026-OLTRE" },
    ],
  },
  {
    code: "VELA-BASE",
    name: "Corso vela base",
    defaultPriceCode: "VELA-BASE-2026",
    defaultAccountCode: "4030",
    includedOutings: 4,
    outingGrants: [{ bucket: "vela", count: 4, faceValueCents: null }],
    variants: [],
  },
  {
    code: "VELA-PERF",
    name: "Corso vela perfezionamento",
    defaultPriceCode: "VELA-PERF-2026",
    defaultAccountCode: "4030",
    includedOutings: 4,
    outingGrants: [{ bucket: "vela", count: 4, faceValueCents: null }],
    variants: [],
  },
  {
    code: "VELA-AVANZATO",
    name: "Corso vela avanzato",
    defaultPriceCode: "VELA-AVANZATO-2026-G1",
    defaultAccountCode: "4030",
    includedOutings: 0,
    outingGrants: [],
    variants: [
      { code: "giornate_1_3", name: "Giornate 1–3", priceCode: "VELA-AVANZATO-2026-G1" },
      { code: "dalla_4", name: "Dalla 4ª giornata", priceCode: "VELA-AVANZATO-2026-G4" },
    ],
  },
  {
    code: "VELA-SPINNAKER",
    name: "Corso spinnaker",
    defaultPriceCode: "VELA-SPINNAKER-2026",
    defaultAccountCode: "4030",
    includedOutings: 0,
    outingGrants: [],
    variants: [{ code: "istruttori", name: "Istruttori", priceCode: "VELA-SPINNAKER-2026-IST" }],
  },
];

export const sampleCourses = [
  {
    code: "PAT-2026-10",
    name: "Patente nautica ottobre 2026",
    startDate: "2026-10-01",
    templateCode: "PATENTE",
  },
  {
    code: "VELA-BASE-2026-05",
    name: "Corso vela base maggio 2026",
    startDate: "2026-05-09",
    templateCode: "VELA-BASE",
  },
  {
    code: "VELA-PERF-2026-06",
    name: "Corso vela perfezionamento giugno 2026",
    startDate: "2026-06-13",
    templateCode: "VELA-PERF",
  },
] as const;
