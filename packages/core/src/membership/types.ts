import { z } from "zod";
import { partyAddressInput, partyConsentInput, partyContactInput } from "../crm/types.ts";
import type { CardTypeRule } from "./cards.ts";

export const MEDICAL_CERT_KINDS = ["non_agonistico", "agonistico"] as const;
type MedicalCertKind = (typeof MEDICAL_CERT_KINDS)[number];

export const MEDICAL_CERT_STATUSES = ["pending_review", "approved", "rejected"] as const;
type MedicalCertStatus = (typeof MEDICAL_CERT_STATUSES)[number];

export const ALLOWED_UPLOAD_MIMES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Upper bound on base64 length for a 5 MB binary file (plus small padding headroom). */
const MAX_BASE64_LEN = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 16;

export const fileUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(ALLOWED_UPLOAD_MIMES),
  base64Data: z.string().min(1).max(MAX_BASE64_LEN),
});

const pdfUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.literal("application/pdf"),
  base64Data: z.string().min(1).max(MAX_BASE64_LEN),
});

interface MedicalCertRow {
  id: string;
  partyId: string;
  kind: MedicalCertKind;
  issuedOn: string;
  expiresOn: string;
  fileStorageKey: string;
  fileName: string;
  fileMimeType: string;
  status: MedicalCertStatus;
  reviewedByUserId: string | null;
  reviewedAt: number | null;
  rejectionReason: string | null;
  createdAt: number;
}

export interface MedicalCertSummary {
  valid: boolean;
  status: "valid" | "expiring_soon" | "expired" | "pending_review" | "rejected" | "missing";
  expiresOn: string | null;
  latestCertId: string | null;
}

interface CardTypeRow extends CardTypeRule {
  id: string;
}

export interface MembershipCardView {
  id: string;
  partyId: string;
  seasonYear: number;
  cardType: string;
  validFrom: string;
  validTo: string;
  graceUntil: string;
  status: "pending_payment" | "active" | "voided";
  federationStatus: "not_applicable" | "to_issue" | "issued";
  externalCardNumber: string | null;
  issuedAt: number | null;
  sourceOperationId: string | null;
}

interface MembershipRequestRow {
  id: string;
  kind: "join" | "renewal" | "card_addon";
  status: "submitted" | "approved" | "rejected" | "cancelled";
  partyId: string | null;
  matchedPartyId: string | null;
  matchReason: "email" | "tax_code" | null;
  seasonYear: number;
  requestedCardsJson: string;
  applicantPayloadJson: string;
  signedPdfStorageKey: string | null;
  medicalCertStorageKey: string | null;
  medicalCertFileName: string | null;
  medicalCertMimeType: string | null;
  medicalCertIssuedOn: string | null;
  medicalCertKind: MedicalCertKind | null;
  paymentMethodHint: "bank_transfer" | "cash";
  operationId: string | null;
  reviewedByUserId: string | null;
  reviewedAt: number | null;
  rejectionReason: string | null;
  idempotencyKey: string | null;
  createdAt: number;
}

const optStr = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));

/** In a patch, a field left out stays as it is and an empty one is cleared. */
const patchStr = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));

export const portalProfilePatchSchema = z.object({
  phone: patchStr(40),
  email: z
    .union([z.literal(""), z.email().max(254)])
    .optional()
    .transform((v) => (v === undefined ? undefined : v.toLowerCase() || null)),
  address: patchStr(200),
  postalCode: patchStr(20),
  city: patchStr(120),
  province: patchStr(40),
  country: patchStr(80),
  contacts: z.array(partyContactInput).max(20).optional(),
  addresses: z.array(partyAddressInput).max(10).optional(),
  consents: z.array(partyConsentInput).max(30).optional(),
});

export const joinRequestPayloadSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  birthDate: z.iso.date(),
  birthPlace: z.string().trim().min(1).max(120),
  birthProvince: optStr(40),
  taxCode: z
    .string()
    .trim()
    .max(32)
    .optional()
    .transform((v) => (v ? v.toUpperCase() : null)),
  address: z.string().trim().min(1).max(200),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(120),
  province: optStr(40),
  country: z.string().trim().min(1).max(80).default("IT"),
  phone: z.string().trim().min(5).max(40),
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase()),
  guardianName: optStr(120),
  initiative: optStr(200),
  statuteAccepted: z.literal(true),
  consents: z.record(z.string().min(1).max(64), z.boolean()).optional(),
  privacyNoticeVersion: z.string().trim().min(1).max(32).optional(),
  seasonYear: z.number().int().min(2000).max(2100).optional(),
  cards: z.array(z.string().trim().min(1).max(64)).min(1).max(10),
  paymentMethodHint: z.enum(["bank_transfer", "cash"]).default("bank_transfer"),
  signedPdf: pdfUploadSchema.optional(),
  medicalCert: fileUploadSchema
    .extend({
      issuedOn: z.iso.date(),
      kind: z.enum(MEDICAL_CERT_KINDS).default("non_agonistico"),
    })
    .optional(),
});

export type JoinRequestPayload = z.output<typeof joinRequestPayloadSchema>;

/** What a request keeps of the form: no files, plus the language it was filled in (absent from API intake). */
export type StoredApplicant = Omit<JoinRequestPayload, "signedPdf" | "medicalCert"> & { locale?: string };

/** Decodes base64 safely into an ArrayBuffer and enforces the 5 MB binary size limit. */
export function decodeBase64File(base64Data: string): ArrayBuffer {
  const cleaned = base64Data.includes(",") ? (base64Data.split(",")[1] ?? "") : base64Data;
  const binary = atob(cleaned);
  if (binary.length === 0) throw new Error("Empty file");
  if (binary.length > MAX_UPLOAD_BYTES) throw new Error("File exceeds maximum size of 5 MB");
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return buffer;
}

export function extensionForMime(mimeType: (typeof ALLOWED_UPLOAD_MIMES)[number]): string {
  switch (mimeType) {
    case "application/pdf":
      return "pdf";
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
  }
}

export interface MembershipRepo {
  listCardTypes(activeOnly?: boolean): Promise<CardTypeRow[]>;
  insertCardType(row: CardTypeRow): Promise<CardTypeRow>;
  updateCardType(
    code: string,
    patch: Partial<
      Pick<
        CardTypeRow,
        | "name"
        | "description"
        | "isBase"
        | "requiresMedicalCert"
        | "federationPartyCode"
        | "periodEndMonth"
        | "periodEndDay"
        | "graceDays"
        | "sortOrder"
        | "active"
      >
    >,
  ): Promise<CardTypeRow | null>;
  deleteCardType(code: string): Promise<boolean>;
  countMembershipsByCardType(code: string): Promise<number>;

  listMedicalCerts(filter: {
    partyId?: string;
    status?: MedicalCertStatus;
  }): Promise<(MedicalCertRow & { partyDisplayName: string; partyEmail: string | null })[]>;
  getMedicalCertById(id: string): Promise<MedicalCertRow | null>;
  insertMedicalCert(
    row: Omit<MedicalCertRow, "createdAt" | "reviewedByUserId" | "reviewedAt" | "rejectionReason">,
  ): Promise<MedicalCertRow>;
  updateMedicalCert(
    id: string,
    patch: Partial<
      Pick<
        MedicalCertRow,
        "status" | "issuedOn" | "expiresOn" | "kind" | "reviewedByUserId" | "reviewedAt" | "rejectionReason"
      >
    >,
  ): Promise<MedicalCertRow | null>;
  /** Also forgets it on the join request it came with, which names the same file. */
  deleteMedicalCert(cert: Pick<MedicalCertRow, "id" | "fileStorageKey">): Promise<void>;

  listFederationCards(filter: {
    status?: "to_issue" | "issued" | "all";
  }): Promise<
    (MembershipCardView & { partyDisplayName: string; partyEmail: string | null; partyTaxCode: string | null })[]
  >;
  listPendingPaymentCards(): Promise<(MembershipCardView & { partyDisplayName: string; partyEmail: string | null })[]>;
  markCardIssued(
    membershipId: string,
    externalCardNumber: string,
    issuedAt: number,
  ): Promise<MembershipCardView | null>;

  findRequestByIdempotencyKey(key: string): Promise<MembershipRequestRow | null>;
  insertRequest(
    row: Omit<
      MembershipRequestRow,
      "createdAt" | "reviewedByUserId" | "reviewedAt" | "rejectionReason" | "operationId" | "partyId"
    >,
  ): Promise<MembershipRequestRow>;
  listRequests(filter: { status?: MembershipRequestRow["status"] }): Promise<
    (MembershipRequestRow & {
      matchedParty: { id: string; displayName: string; email: string | null; taxCode: string | null } | null;
    })[]
  >;
  getRequestById(id: string): Promise<MembershipRequestRow | null>;
  /** Takes a submitted request for one reviewer; `null` when it is settled, or claimed since `staleBefore`. */
  claimRequest(id: string, claimedAt: number, staleBefore: number): Promise<MembershipRequestRow | null>;
  /** Writes to a request only while the claim made at `claimedAt` still holds; `null` when it does not. */
  updateClaimedRequest(
    id: string,
    claimedAt: number,
    patch: Partial<
      Pick<
        MembershipRequestRow,
        | "status"
        | "partyId"
        | "operationId"
        | "reviewedByUserId"
        | "reviewedAt"
        | "rejectionReason"
        | "signedPdfStorageKey"
        | "medicalCertStorageKey"
      >
    >,
  ): Promise<MembershipRequestRow | null>;

  findPartiesByEmail(
    email: string,
  ): Promise<{ id: string; displayName: string; email: string | null; taxCode: string | null; tags: string[] }[]>;
  findPartyByTaxCode(
    taxCode: string,
  ): Promise<{ id: string; displayName: string; email: string | null; taxCode: string | null; tags: string[] } | null>;
  listReceiptsForParty(partyId: string): Promise<
    {
      id: string;
      operationId: string;
      formattedNumber: string;
      issueDate: string;
      totalCents: number;
      paymentMethod: string;
      status: "issued" | "voided";
    }[]
  >;
}

export interface ApiKeyRow {
  id: string;
  organizationId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  createdByUserId: string;
  lastUsedAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}
