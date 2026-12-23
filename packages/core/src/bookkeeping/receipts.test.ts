import { expect, test } from "vitest";
import { profile } from "./fixtures.ts";
import type { PartyRef } from "./ports.ts";
import { buildReceipt, receiptDocument } from "./receipts.ts";

const minor: PartyRef = {
  id: "pty_luca",
  userId: null,
  kind: "person",
  displayName: "Luca Verdi",
  taxCode: "VRDLCU15A01H501Z",
  birthYear: 2015,
  tags: [],
};
const lines = [
  { description: "Tessera UISP 2026", amountCents: 5000 },
  { description: "Corso vela", amountCents: 12_000 },
];
const stored = (row: ReturnType<typeof buildReceipt>) => ({
  ...row,
  operationId: "opr_1",
  formattedNumber: "2026/0007",
  status: "issued" as const,
  voidReason: null,
});

test("a receipt paid by a parent names both the child and the payer, as the deduction requires", () => {
  const receipt = buildReceipt(profile, {
    id: "rcp_1",
    issueDate: "2026-03-05",
    beneficiary: minor,
    payer: { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" },
    method: "bank_transfer",
    lines,
  });
  expect(receipt).toMatchObject({
    receiptYear: 2026,
    beneficiaryPartyId: "pty_luca",
    payerName: "Paola Verdi",
    payerTaxCode: "VRDPLA80A41H501X",
    totalCents: 17_000,
    legalNotesJson: JSON.stringify([
      "Operazione fuori campo IVA ai sensi dell'art. 4, c. 4, D.P.R. 633/1972 – proroga al 01/01/2036 ex D.Lgs. 186/2025",
      "Esente da imposta di bollo in modo assoluto ai sensi dell'art. 27-bis, Tabella B, D.P.R. 642/1972",
    ]),
  });

  expect(receiptDocument(profile, stored(receipt), minor)).toMatchObject({
    number: "2026/0007",
    issuer: { legalName: "ASD Vela Test", taxCode: "90000000000" },
    beneficiary: { name: "Luca Verdi", taxCode: "VRDLCU15A01H501Z" },
    payer: { name: "Paola Verdi", taxCode: "VRDPLA80A41H501X" },
    sport: "Vela",
    lines,
    totalCents: 17_000,
    isTraceable: true,
    paymentLine: "Modalità di pagamento: Bonifico bancario – pagamento tracciabile",
    legalNotes: [
      "Operazione fuori campo IVA ai sensi dell'art. 4, c. 4, D.P.R. 633/1972 – proroga al 01/01/2036 ex D.Lgs. 186/2025",
      "Esente da imposta di bollo in modo assoluto ai sensi dell'art. 27-bis, Tabella B, D.P.R. 642/1972",
    ],
  });
});

test("a cash receipt says it is not deductible, and the payer defaults to the beneficiary", () => {
  const receipt = buildReceipt(profile, {
    id: "rcp_2",
    issueDate: "2026-03-05",
    beneficiary: minor,
    method: "cash",
    lines,
  });
  expect(receipt).toMatchObject({ payerName: "Luca Verdi", payerTaxCode: "VRDLCU15A01H501Z" });

  const document = receiptDocument(profile, stored(receipt), minor);
  expect(document.payer).toBeNull();
  expect(document.isTraceable).toBe(false);
  expect(document.paymentLine).toBe("Modalità di pagamento: Contanti – non detraibile ai fini IRPEF");
  // His name is corrected later: still his own receipt, not one paid by someone called "Luca Verdi".
  expect(receiptDocument(profile, stored(receipt), { ...minor, displayName: "Luca Verdi Rossi" }).payer).toBeNull();
});

test("the stamp-duty exemption is only printed for organizations that have it", () => {
  const taxed = { ...profile, tags: ["it-asd"] };
  const receipt = buildReceipt(taxed, {
    id: "rcp_3",
    issueDate: "2026-03-05",
    beneficiary: minor,
    method: "cash",
    lines,
  });
  expect(JSON.parse(receipt.legalNotesJson)).toEqual([
    "Operazione fuori campo IVA ai sensi dell'art. 4, c. 4, D.P.R. 633/1972 – proroga al 01/01/2036 ex D.Lgs. 186/2025",
  ]);
});

test("a receipt keeps the issuer it was issued by, or shows today's while the club had no tax code", () => {
  const input = { id: "rcp_4", issueDate: "2026-03-05", beneficiary: minor, method: "cash" as const, lines };
  const moved = { ...profile, legalName: "ASD Nuovo Nome", legalAddress: "Molo 2", taxCode: "91111111111" };

  const issued = stored(buildReceipt({ ...profile, legalAddress: "Molo 1" }, input));
  expect(receiptDocument(moved, issued, minor).issuer).toEqual({
    legalName: "ASD Vela Test",
    legalAddress: "Molo 1",
    taxCode: "90000000000",
    vatNumber: null,
  });

  const { taxCode: _, ...unset } = profile;
  const early = stored(buildReceipt(unset, input));
  expect(receiptDocument(moved, early, minor).issuer).toMatchObject({ legalAddress: "Molo 2", taxCode: "91111111111" });
});
