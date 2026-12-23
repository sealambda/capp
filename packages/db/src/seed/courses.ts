import type { SeedPrice } from "./types.ts";

// Italian sailing starter pack: sample course templates (with variants and progressive pricing
// tiers as tenant data), sample instances, and 2026 prices.

const licence = { tags: ["corso", "patente"], defaultAccountCode: "4020" };
const sailing = { tags: ["corso", "vela"], defaultAccountCode: "4030" };

export const coursePrices2026: SeedPrice[] = [
  // Patente Nautica: 4 base tracks
  {
    ...licence,
    code: "PAT-2026-ENTRO-M",
    name: "Patente nautica entro 12 miglia, motore",
    grossAmountCents: 70000,
  },
  {
    ...licence,
    code: "PAT-2026-ENTRO-MV",
    name: "Patente nautica entro 12 miglia, motore + vela",
    grossAmountCents: 115000,
  },
  {
    ...licence,
    code: "PAT-2026-OLTRE-M",
    name: "Patente nautica oltre 12 miglia, motore",
    grossAmountCents: 100000,
  },
  {
    ...licence,
    code: "PAT-2026-OLTRE-MV",
    name: "Patente nautica oltre 12 miglia, motore + vela",
    grossAmountCents: 135000,
  },
  // Patente Nautica: 5 extensions
  {
    ...licence,
    code: "PAT-2026-EXT-EM-EMV",
    name: "Integrazione entro motore → entro motore + vela",
    grossAmountCents: 85000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-EM-OM",
    name: "Integrazione entro motore → oltre motore",
    grossAmountCents: 60000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-EM-OMV",
    name: "Integrazione entro motore → oltre motore + vela",
    grossAmountCents: 105000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-EMV-OMV",
    name: "Integrazione entro motore + vela → oltre motore + vela",
    grossAmountCents: 60000,
  },
  {
    ...licence,
    code: "PAT-2026-EXT-OM-OMV",
    name: "Integrazione oltre motore → oltre motore + vela",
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

export const patenteSampleVariants = [
  { code: "entro_motore", name: "Entro 12 miglia — Motore", priceCode: "PAT-2026-ENTRO-M" },
  { code: "entro_motore_vela", name: "Entro 12 miglia — Motore + Vela", priceCode: "PAT-2026-ENTRO-MV" },
  { code: "oltre_motore", name: "Oltre 12 miglia — Motore", priceCode: "PAT-2026-OLTRE-M" },
  { code: "oltre_motore_vela", name: "Oltre 12 miglia — Motore + Vela", priceCode: "PAT-2026-OLTRE-MV" },
  {
    code: "ext_entro_motore_to_entro_vela",
    name: "Integrazione: entro motore → entro vela",
    priceCode: "PAT-2026-EXT-EM-EMV",
  },
  {
    code: "ext_entro_motore_to_oltre_motore",
    name: "Integrazione: entro motore → oltre motore",
    priceCode: "PAT-2026-EXT-EM-OM",
  },
  {
    code: "ext_entro_motore_to_oltre_vela",
    name: "Integrazione: entro motore → oltre vela",
    priceCode: "PAT-2026-EXT-EM-OMV",
  },
  {
    code: "ext_entro_vela_to_oltre_vela",
    name: "Integrazione: entro vela → oltre vela",
    priceCode: "PAT-2026-EXT-EMV-OMV",
  },
  {
    code: "ext_oltre_motore_to_oltre_vela",
    name: "Integrazione: oltre motore → oltre vela",
    priceCode: "PAT-2026-EXT-OM-OMV",
  },
];

export const sampleCourseTemplates = [
  {
    code: "PATENTE",
    name: "Patente nautica",
    priceTag: "patente",
    defaultPriceCode: null,
    defaultAccountCode: "4020",
    variants: patenteSampleVariants,
    pricingTiers: [],
  },
  {
    code: "VELA-BASE",
    name: "Corso vela base",
    priceTag: "vela",
    defaultPriceCode: "VELA-BASE-2026",
    defaultAccountCode: "4030",
    variants: [],
    pricingTiers: [],
  },
  {
    code: "VELA-PERF",
    name: "Corso vela perfezionamento",
    priceTag: "vela",
    defaultPriceCode: "VELA-PERF-2026",
    defaultAccountCode: "4030",
    variants: [],
    pricingTiers: [],
  },
  {
    code: "VELA-AVANZATO",
    name: "Corso vela avanzato",
    priceTag: "vela",
    defaultPriceCode: "VELA-AVANZATO-2026-G1",
    defaultAccountCode: "4030",
    variants: [],
    pricingTiers: [{ afterEnrollments: 3, priceCode: "VELA-AVANZATO-2026-G4" }],
  },
  {
    code: "VELA-SPINNAKER",
    name: "Corso spinnaker",
    priceTag: "vela",
    defaultPriceCode: "VELA-SPINNAKER-2026",
    defaultAccountCode: "4030",
    variants: [],
    pricingTiers: [],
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
