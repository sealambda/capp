import type { SeedPrice } from "./types.ts";

// Sailing activity seed data: outing/rental/reimbursement prices and sample fleet.

const outing = { tags: ["uscita"], defaultAccountCode: "4030", commercialAccountCode: "4110" };
const rental = { tags: ["noleggio"], defaultAccountCode: "4040", commercialAccountCode: "4110" };
// The outing form asks "what kind of outing" with these names: they say that, not whose money it is.
const instructorRefund = { tags: ["rimborso-uscita"], defaultAccountCode: "5010", payableAccountCode: "2010" };
const people = (count: number) => ({
  code: `USCITA-2026-${count}`,
  name: `Uscita in barca 2026, ${count} ${count === 1 ? "persona" : "persone"} a bordo`,
  conditions: { headcount: String(count) },
});

export const sailingPrices2026: SeedPrice[] = [
  { ...outing, ...people(1), grossAmountCents: 15000 },
  { ...outing, ...people(2), grossAmountCents: 7500 },
  { ...outing, ...people(3), grossAmountCents: 5000 },
  { ...outing, ...people(4), grossAmountCents: 5000 },
  {
    ...instructorRefund,
    code: "RIMBORSO-USCITA-2026-SCUOLA",
    name: "Uscita scuola",
    grossAmountCents: 4000,
  },
  {
    ...instructorRefund,
    code: "RIMBORSO-USCITA-2026-CROCIERA",
    name: "Uscita in crociera",
    grossAmountCents: 6000,
  },
  {
    ...rental,
    code: "NOLEGGIO-2026-SOCI",
    name: "Noleggio barca 2026, soci",
    conditions: { role: "member" },
    grossAmountCents: 15000,
  },
  {
    ...rental,
    code: "NOLEGGIO-2026-ISTRUTTORI",
    name: "Noleggio barca 2026, istruttori",
    conditions: { role: "instructor" },
    grossAmountCents: 7500,
  },
  {
    ...rental,
    code: "NOLEGGIO-2026-NON-SOCI",
    name: "Noleggio barca 2026, non soci",
    conditions: { role: "non_member" },
    grossAmountCents: 18300,
  },
  {
    tags: ["parcheggio"],
    defaultAccountCode: "4220",
    code: "PARCHEGGIO-2026",
    name: "Parcheggio marina 2026",
    grossAmountCents: 500,
  },
];

// Tags are free labels: what an instructor is reimbursed depends on the outing, not on the boat.
export const sampleBoats = [
  { code: "B1", name: "Barca 1", tagsJson: '["scuola"]' },
  { code: "B2", name: "Barca 2", tagsJson: '["scuola"]' },
  { code: "B3", name: "Barca 3", tagsJson: '["scuola"]' },
  { code: "B4", name: "Barca 4", tagsJson: '["crociera"]' },
  { code: "B5", name: "Barca 5", tagsJson: '["crociera"]' },
];
