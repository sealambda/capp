import type { PartyRef, StoredReceipt } from "./ports.ts";
import {
  hasTag,
  type OrgBookkeepingProfile,
  type PaymentMethod,
  parseJson,
  type ReceiptLine,
  type ReceiptRow,
} from "./types.ts";

// Receipt wording comes from the organization's jurisdiction module (`profile.receipt`) and its
// sport label (`profile.sport`): legal text of the fiscal document, whatever language the app is in.

/** Only traceable payments are deductible (art. 15 TUIR): cash is the one method that is not. */
const isTraceable = (method: PaymentMethod) => method !== "cash";

const issuerOf = (profile: OrgBookkeepingProfile) => ({
  legalName: profile.legalName,
  legalAddress: profile.legalAddress ?? null,
  taxCode: profile.taxCode ?? null,
  vatNumber: profile.vatNumber ?? null,
});

/** The receipt an operation issues. Its number is assigned by the database when it is posted. */
export function buildReceipt(
  profile: OrgBookkeepingProfile,
  input: {
    id: string;
    issueDate: string;
    beneficiary: PartyRef;
    /** Who paid, when it is not the beneficiary: a parent paying for a minor. */
    payer?: { name: string; taxCode?: string } | undefined;
    method: PaymentMethod;
    lines: ReceiptLine[];
  },
): ReceiptRow {
  const { fiscalLegend, bolloLegend } = profile.receipt;
  const legalNotes = [fiscalLegend, hasTag(profile, "bollo-exempt") ? bolloLegend : null].filter(
    (note): note is string => Boolean(note),
  );
  return {
    id: input.id,
    receiptYear: Number(input.issueDate.slice(0, 4)),
    issueDate: input.issueDate,
    beneficiaryPartyId: input.beneficiary.id,
    payerName: input.payer?.name ?? input.beneficiary.displayName,
    payerTaxCode: input.payer ? (input.payer.taxCode ?? null) : input.beneficiary.taxCode,
    paymentMethod: input.method,
    totalCents: input.lines.reduce((sum, line) => sum + line.amountCents, 0),
    linesJson: JSON.stringify(input.lines),
    legalNotesJson: JSON.stringify(legalNotes),
    // Without a tax code there is nothing worth keeping: the copy then prints it once the club has set it.
    issuerJson: profile.taxCode ? JSON.stringify(issuerOf(profile)) : null,
  };
}

/** A stored receipt with everything a printed copy must show. */
export function receiptDocument(profile: OrgBookkeepingProfile, receipt: StoredReceipt, beneficiary: PartyRef) {
  const method = receipt.paymentMethod as PaymentMethod;
  const traceable = isTraceable(method);
  const { paymentPrefix, traceableLabel, nonTraceableLabel, methodLabels } = profile.receipt;
  const methodLabel = methodLabels[method] ?? receipt.paymentMethod;
  const paymentLine = `${paymentPrefix}: ${methodLabel} – ${traceable ? traceableLabel : nonTraceableLabel}`;
  // The name as it was at issue, or the same tax code: a name corrected since is the same person.
  const paidByBeneficiary =
    receipt.payerName === beneficiary.displayName ||
    (receipt.payerTaxCode !== null && receipt.payerTaxCode === beneficiary.taxCode);
  return {
    id: receipt.id,
    operationId: receipt.operationId,
    number: receipt.formattedNumber,
    issueDate: receipt.issueDate,
    status: receipt.status,
    voidReason: receipt.voidReason,
    issuer: receipt.issuerJson ? parseJson<ReturnType<typeof issuerOf>>(receipt.issuerJson) : issuerOf(profile),
    beneficiary: { name: beneficiary.displayName, taxCode: beneficiary.taxCode },
    payer: paidByBeneficiary ? null : { name: receipt.payerName, taxCode: receipt.payerTaxCode },
    sport: profile.sport,
    lines: parseJson<ReceiptLine[]>(receipt.linesJson),
    totalCents: receipt.totalCents,
    isTraceable: traceable,
    paymentLine,
    legalNotes: parseJson<string[]>(receipt.legalNotesJson),
  };
}
