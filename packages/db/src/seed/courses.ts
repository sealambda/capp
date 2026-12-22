import type { SeedPrice } from "./types.ts";

// Courses activity seed data: sailing and licence course templates, sample instances, and 2026 prices.

const licence = { tags: ["corso", "patente"], defaultAccountCode: "4020" };
const sailing = { tags: ["corso", "vela"], defaultAccountCode: "4030" };

export const coursePrices2026: SeedPrice[] = [
  // Patente Nautica: 4 base tracks
  {
    ...licence,
    code: "PAT-2026-ENTRO-M",
    name: "Patente nautica entro 12 miglia, motore",
    conditions: { track: "entro_motore" },
    grossAmountCents: 70000,
  },
  {
    ...licence,
    code: "PAT-2026-ENTRO-MV",
    name: "Patente nautica entro 12 miglia, motore + vela",
    conditions: { track: "entro_motore_vela" },
    grossAmountCents: 115000,
  },
  {
    ...licence,
    code: "PAT-2026-OLTRE-M",
    name: "Patente nautica oltre 12 miglia, motore",
    conditions: { track: "oltre_motore" },
    grossAmountCents: 100000,
  },
  {
    ...licence,
    code: "PAT-2026-OLTRE-MV",
    name: "Patente nautica oltre 12 miglia, motore + vela",
    conditions: { track: "oltre_motore_vela" },
    grossAmountCents: 135000,
  },
  // Patente Nautica: 5 extensions
  {
    ...licence,
    code: "PAT-2026-EXT-EM-EMV",
    name: "Integrazione entro motore → entro motore + vela",
    conditions: { track: "ext_entro_motore_to_entro_vela" },
    grossAmountCents: 85000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-EM-OM",
    name: "Integrazione entro motore → oltre motore",
    conditions: { track: "ext_entro_motore_to_oltre_motore" },
    grossAmountCents: 60000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-EM-OMV",
    name: "Integrazione entro motore → oltre motore + vela",
    conditions: { track: "ext_entro_motore_to_oltre_vela" },
    grossAmountCents: 105000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-EMV-OMV",
    name: "Integrazione entro motore + vela → oltre motore + vela",
    conditions: { track: "ext_entro_vela_to_oltre_vela" },
    grossAmountCents: 60000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-OM-OMV",
    name: "Integrazione oltre motore → oltre motore + vela",
    conditions: { track: "ext_oltre_motore_to_oltre_vela" },
    grossAmountCents: 85000,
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
    kind: "patente" as const,
    priceTag: "patente",
    defaultPriceCode: null,
    defaultAccountCode: "4020",
  },
  {
    code: "VELA-BASE",
    name: "Corso vela base",
    kind: "standard" as const,
    priceTag: "vela",
    defaultPriceCode: "VELA-BASE-2026",
    defaultAccountCode: "4030",
  },
  {
    code: "VELA-PERF",
    name: "Corso vela perfezionamento",
    kind: "standard" as const,
    priceTag: "vela",
    defaultPriceCode: "VELA-PERF-2026",
    defaultAccountCode: "4030",
  },
  {
    code: "VELA-AVANZATO",
    name: "Corso vela avanzato",
    kind: "standard" as const,
    priceTag: "vela",
    defaultPriceCode: "VELA-AVANZATO-2026-G1",
    defaultAccountCode: "4030",
  },
  {
    code: "VELA-SPINNAKER",
    name: "Corso spinnaker",
    kind: "standard" as const,
    priceTag: "vela",
    defaultPriceCode: "VELA-SPINNAKER-2026",
    defaultAccountCode: "4030",
  },
] as const;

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
