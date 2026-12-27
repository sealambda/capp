import { z } from "zod";

export const CONTACT_CHANNELS = ["email", "phone"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

export const CONTACT_LABELS = ["personal", "work", "mobile", "home", "emergency", "billing", "other"] as const;
export const ADDRESS_LABELS = ["residence", "domicile", "billing", "other"] as const;
/** Whatever names a person or gives them a right, each with its number and its expiry. A stored kind is any text. */
export const IDENTIFIER_KINDS = [
  "codice_fiscale",
  "vat_number",
  "id_card",
  "passport",
  "nautical_licence",
  "gmdss",
  "licence",
  "other",
] as const;
export const CONSENT_CHANNELS = ["email", "phone", "media", "other"] as const;
export const CONSENT_SOURCES = ["join_form", "portal", "staff", "import"] as const;

export type ConsentSource = (typeof CONSENT_SOURCES)[number];
type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

export const optDate = z
  .union([z.literal(""), z.iso.date(), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

export const partyContactInput = z
  .object({
    id: z.string().min(1).max(64).optional(),
    channel: z.enum(CONTACT_CHANNELS),
    value: z.string().trim().min(1).max(254),
    label: z.string().trim().min(1).max(40).default("personal"),
    isPreferred: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    if (val.channel === "email") {
      if (!z.email().safeParse(val.value).success) {
        ctx.addIssue({ code: "custom", path: ["value"], message: "Invalid email address" });
      }
    } else if (val.value.length < 5) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Phone number is too short" });
    }
  })
  .transform((val) => ({
    ...val,
    value: val.channel === "email" ? val.value.toLowerCase() : val.value,
  }));

export const partyAddressInput = z.object({
  id: z.string().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(40).default("residence"),
  street: z.string().trim().min(1).max(200),
  postalCode: optText(20),
  city: z.string().trim().min(1).max(120),
  province: optText(40),
  country: z.string().trim().min(1).max(80).default("IT"),
  isPrimary: z.boolean().default(false),
});

export const partyIdentifierInput = z
  .object({
    id: z.string().min(1).max(64).optional(),
    kind: z.string().trim().min(1).max(64),
    value: z.string().trim().min(1).max(120),
    issuer: optText(120),
    issuedOn: optDate,
    expiresOn: optDate,
    isPrimary: z.boolean().default(true),
  })
  .transform((val) => ({
    ...val,
    value: val.kind === "codice_fiscale" || val.kind === "vat_number" ? val.value.toUpperCase() : val.value,
  }));

/** In a patch, a field left out stays as it is and an empty one is cleared. */
const patchText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));

export const memberRecordInput = z.object({
  guardianName: patchText(120),
  initiative: patchText(200),
  privacyNoticeVersion: patchText(32),
});

export const partyConsentInput = z.object({
  purposeCode: z.string().trim().min(1).max(64),
  granted: z.boolean(),
});

export const consentPurposeInput = z.object({
  id: z.string().min(1).max(64).optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9_]+$/, "Code must be lowercase letters, numbers, or underscores"),
  name: z.string().trim().min(1).max(120),
  description: optText(300),
  channel: z.enum(CONSENT_CHANNELS).default("email"),
  showOnJoinForm: z.boolean().default(true),
  showInPortal: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
});

export const segmentRuleSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("course_template"),
    operator: z.enum(["attended", "not_attended"]),
    templateId: z.string().min(1).max(120),
    year: z.number().int().min(2000).max(2100).optional(),
  }),
  z.object({
    type: z.literal("course_instance"),
    operator: z.enum(["attended", "not_attended"]),
    courseId: z.string().min(1).max(120),
  }),
  z.object({
    type: z.literal("membership_card"),
    operator: z.enum(["has_active", "has_any", "missing"]),
    cardType: z.string().min(1).max(64).optional(),
    seasonYear: z.number().int().min(2000).max(2100).optional(),
  }),
  z.object({
    type: z.literal("consent"),
    purposeCode: z.string().min(1).max(64),
    granted: z.boolean(),
  }),
  z.object({
    type: z.literal("tag"),
    operator: z.enum(["has", "not_has"]),
    tag: z.string().min(1).max(40),
  }),
  z.object({
    type: z.literal("crm_tag"),
    operator: z.enum(["has", "not_has"]),
    tag: z.string().min(1).max(40),
  }),
  z.object({
    type: z.literal("contact"),
    channel: z.enum(CONTACT_CHANNELS),
    present: z.boolean(),
  }),
  z.object({
    type: z.literal("kind"),
    kind: z.enum(["person", "organization"]),
  }),
  z.object({
    type: z.literal("initiative"),
    contains: z.string().trim().min(1).max(120),
  }),
]);

export type SegmentRule = z.output<typeof segmentRuleSchema>;

export const segmentPreviewInput = z.object({
  matchMode: z.enum(["all", "any"]).default("all"),
  rules: z.array(segmentRuleSchema).max(20),
});

export const segmentInput = segmentPreviewInput.extend({
  id: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(120),
  description: optText(300),
});

export interface PartyContactRow {
  id: string;
  partyId: string;
  channel: ContactChannel;
  value: string;
  label: string;
  isPreferred: boolean;
}

export interface PartyAddressRow {
  id: string;
  partyId: string;
  label: string;
  street: string;
  postalCode: string | null;
  city: string;
  province: string | null;
  country: string;
  isPrimary: boolean;
}

export interface PartyIdentifierRow {
  id: string;
  partyId: string;
  kind: string;
  value: string;
  issuer: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  isPrimary: boolean;
}

export interface ConsentPurposeRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  channel: ConsentChannel;
  showOnJoinForm: boolean;
  showInPortal: boolean;
  sortOrder: number;
  active: boolean;
}

export interface PartyConsentRow {
  id: string;
  partyId: string;
  purposeCode: string;
  granted: boolean;
  source: ConsentSource;
  noticeVersion: string | null;
  updatedAt: number;
}

export interface MemberRecordRow {
  partyId: string;
  guardianName: string | null;
  initiative: string | null;
  statuteAcceptedAt: number | null;
  privacyNoticeVersion: string | null;
}

export interface SegmentRow {
  id: string;
  name: string;
  description: string | null;
  matchMode: "all" | "any";
  rules: SegmentRule[];
  createdByUserId: string;
  createdAt: number;
  updatedAt: number;
}

export interface EnrollmentFact {
  partyId: string;
  courseId: string;
  courseName: string;
  templateId: string | null;
  templateCode: string | null;
  startDate: string | null;
  createdAt: number;
}

export interface AudienceRow {
  id: string;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  kind: "person" | "organization";
  preferredEmail: string | null;
  loginEmail: string | null;
  preferredPhone: string | null;
  tags: string[];
  crmTags: string[];
  activeCards: string[];
  courses: string[];
  grantedConsents: string[];
}
