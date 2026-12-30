import { z } from "zod";
import type {
  BookkeepingRepo,
  CourseRef,
  CoursesPort,
  CourseVariant,
  OrgProfilePort,
  OutingBucketBalance,
} from "./bookkeeping/ports.ts";
import type { createBookkeepingService } from "./bookkeeping/service.ts";
import type { OutingGrant } from "./bookkeeping/types.ts";
import { todayInTimeZone } from "./bookkeeping/types.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import { type Actor, authorize } from "./rbac.ts";

export const courseVariantSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  priceCode: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null)),
});

export const outingGrantSchema = z.object({
  bucket: z.string().trim().min(1).max(40),
  count: z.number().int().min(1).max(100),
  faceValueCents: z
    .number()
    .int()
    .positive()
    .max(1_000_000_000)
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});

export interface CourseTemplate {
  id: string;
  code: string;
  name: string;
  defaultPriceCode: string | null;
  defaultAccountCode: string;
  variants: CourseVariant[];
  includedOutings: number;
  outingGrants: OutingGrant[];
  active: boolean;
}

export interface Course extends CourseRef {
  templateCode: string | null;
  templateName: string | null;
  instancePriceCode: string | null;
  active: boolean;
  participantCount: number;
}

export interface CourseParticipant {
  id: string;
  partyId: string;
  partyName: string;
  variant: string | null;
  variantName: string | null;
  priceCents: number | null;
  sourceOperationId: string | null;
  createdAt: number;
}

export interface CoursesRepo extends CoursesPort {
  listTemplates(): Promise<CourseTemplate[]>;
  getTemplate(templateId: string): Promise<CourseTemplate | null>;
  saveTemplate(values: Omit<CourseTemplate, "id"> & { id?: string | undefined }): Promise<CourseTemplate | null>;
  listCourses(): Promise<Course[]>;
  getCourse(courseId: string): Promise<Course | null>;
  saveCourse(values: {
    id?: string | undefined;
    code: string;
    name: string;
    kind: "course" | "project";
    beneficiaryPartyId: string | null;
    startDate: string | null;
    active: boolean;
    templateId: string | null;
    defaultPriceCode: string | null;
    defaultPriceCents: number | null;
  }): Promise<Course | null>;
  instantiateCourse(
    courseId: string,
    values: {
      code: string;
      name: string;
      kind: "course" | "project";
      beneficiaryPartyId: string | null;
      startDate: string | null;
      active: boolean;
      templateId: string | null;
      defaultPriceCode: string | null;
      defaultPriceCents: number | null;
    },
    participants: { id: string; partyId: string; variant: string | null; priceCents: number | null }[],
  ): Promise<Course>;
  listCourseEnrollments(courseId: string): Promise<CourseParticipant[]>;
  /** How many of these ids are people or organizations in this club's directory. */
  countParties(partyIds: string[]): Promise<number>;
  /** `false` when the party is not in this club's directory, or already on the course. */
  addEnrollment(input: {
    id: string;
    courseId: string;
    partyId: string;
    variant: string | null;
    priceCents: number | null;
  }): Promise<boolean>;
  removeUnbilledEnrollment(courseId: string, enrollmentId: string): Promise<boolean>;
}

const optionalCode = z
  .string()
  .trim()
  .max(64)
  .nullable()
  .optional()
  .transform((value) => (value ? value : null));

const optionalCents = z
  .number()
  .int()
  .positive()
  .max(1_000_000_000)
  .nullable()
  .optional()
  .transform((v) => v ?? null);

export const courseTemplateInput = z.object({
  id: z.string().optional(),
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  defaultPriceCode: optionalCode,
  defaultAccountCode: z.string().regex(/^\d{4}$/),
  variants: z
    .array(courseVariantSchema)
    .max(50)
    .default([])
    .refine((rows) => new Set(rows.map((row) => row.code)).size === rows.length, {
      message: "Each variant code may appear only once",
    }),
  includedOutings: z.number().int().min(0).max(100).optional(),
  outingGrants: z
    .array(outingGrantSchema)
    .max(20)
    .optional()
    .refine((rows) => !rows || new Set(rows.map((row) => row.bucket)).size === rows.length, {
      message: "Each outing credit bucket may appear only once",
    }),
  active: z.boolean().default(true),
});

export const courseInput = z.object({
  id: z.string().optional(),
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["course", "project"]).default("course"),
  beneficiaryPartyId: optionalCode,
  startDate: z.iso.date().nullable().default(null),
  templateId: optionalCode,
  defaultPriceCode: optionalCode,
  defaultPriceCents: optionalCents,
  active: z.boolean().default(true),
});

export const courseParticipantInput = z.object({
  partyId: z.string().min(1).max(64),
  variant: optionalCode,
  priceCents: optionalCents,
});

export const instantiateCourseInput = z.object({
  templateId: optionalCode,
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["course", "project"]).default("course"),
  beneficiaryPartyId: optionalCode,
  startDate: z.iso.date().nullable().default(null),
  defaultPriceCode: optionalCode,
  defaultPriceCents: optionalCents,
  participants: z
    .array(courseParticipantInput)
    .max(50)
    .default([])
    .refine((rows) => new Set(rows.map((row) => row.partyId)).size === rows.length, {
      message: "Each participant may appear only once",
    }),
});

function assertValidVariant(variant: string | null, variants: readonly CourseVariant[]) {
  if (!variant) return;
  if (!variants.some((candidate) => candidate.code === variant)) {
    throw new ValidationError(`Variant "${variant}" is not configured for this course`);
  }
}

/** Course templates (catalog) and course instances/editions with participant rosters. */
export function createCoursesService({
  actor,
  courses,
  bookkeeping,
  submit,
  profile,
  newId,
}: {
  actor: Actor;
  courses: CoursesRepo;
  bookkeeping: Pick<BookkeepingRepo, "findOperation">;
  /** The bookkeeping service's: what charges someone for a course. */
  submit: ReturnType<typeof createBookkeepingService>["submit"];
  profile: OrgProfilePort;
  newId: (prefix: string) => string;
}) {
  const organization = { organizationId: actor.organizationId };
  return {
    async listTemplates() {
      authorize(actor, "courses:read", organization);
      return courses.listTemplates();
    },

    async saveTemplate(input: z.output<typeof courseTemplateInput>) {
      authorize(actor, "courses:manage", organization);
      const existing = await courses.listTemplates();
      if (existing.some((template) => template.code === input.code && template.id !== input.id)) {
        throw new ConflictError("Another course template has that code");
      }
      const outingGrants =
        input.outingGrants ??
        ((input.includedOutings ?? 0) > 0
          ? [{ bucket: "generic", count: input.includedOutings ?? 0, faceValueCents: null }]
          : []);
      const includedOutings = outingGrants.reduce((sum, grant) => sum + grant.count, 0);
      const saved = await courses.saveTemplate({ ...input, outingGrants, includedOutings });
      if (!saved) throw new NotFoundError("Course template not found");
      return saved;
    },

    /** Outings a person has already paid for with a course, and not used yet. */
    async outingsLeft(partyId: string) {
      authorize(actor, "courses:read", organization);
      return (await courses.outingsLeft([partyId]))[partyId] ?? 0;
    },

    /** Typed outing credit balances for the given parties. */
    async outingBalances(partyIds: string[]): Promise<Record<string, OutingBucketBalance[]>> {
      authorize(actor, "courses:read", organization);
      return courses.outingBalances(partyIds);
    },

    async listCourses() {
      authorize(actor, "courses:read", organization);
      return courses.listCourses();
    },

    async getCourseDetail(courseId: string) {
      authorize(actor, "courses:read", organization);
      const course = await courses.getCourse(courseId);
      if (!course) throw new NotFoundError("Course not found");
      const participants = await courses.listCourseEnrollments(courseId);
      return { course, participants };
    },

    async saveCourse(input: z.output<typeof courseInput>) {
      authorize(actor, "courses:manage", organization);
      const existing = await courses.listCourses();
      if (existing.some((course) => course.code === input.code && course.id !== input.id)) {
        throw new ConflictError("Another course has that code");
      }
      if (input.templateId && !(await courses.getTemplate(input.templateId))) {
        throw new NotFoundError("Course template not found");
      }
      const saved = await courses.saveCourse(input);
      if (!saved) throw new NotFoundError("Course not found");
      return saved;
    },

    async instantiateCourse(input: z.output<typeof instantiateCourseInput>) {
      authorize(actor, "courses:manage", organization);
      const existing = await courses.listCourses();
      if (existing.some((course) => course.code === input.code)) {
        throw new ConflictError("Another course has that code");
      }
      let template: CourseTemplate | null = null;
      if (input.templateId) {
        template = await courses.getTemplate(input.templateId);
        if (!template) throw new NotFoundError("Course template not found");
      }
      for (const participant of input.participants) {
        assertValidVariant(participant.variant, template?.variants ?? []);
      }
      const partyIds = input.participants.map((participant) => participant.partyId);
      if (partyIds.length > 0 && (await courses.countParties(partyIds)) !== partyIds.length) {
        throw new NotFoundError("Person not found");
      }
      const courseId = newId("crs");
      const course = await courses.instantiateCourse(
        courseId,
        {
          code: input.code,
          name: input.name,
          kind: input.kind,
          beneficiaryPartyId: input.beneficiaryPartyId,
          startDate: input.startDate,
          active: true,
          templateId: input.templateId,
          defaultPriceCode: input.defaultPriceCode ?? template?.defaultPriceCode ?? null,
          defaultPriceCents: input.defaultPriceCents,
        },
        input.participants.map((p) => ({
          id: newId("enr"),
          partyId: p.partyId,
          variant: p.variant,
          priceCents: p.priceCents,
        })),
      );
      const participants = await courses.listCourseEnrollments(courseId);
      return { course, participants };
    },

    async addParticipant(courseId: string, input: z.output<typeof courseParticipantInput>) {
      authorize(actor, "courses:manage", organization);
      const course = await courses.getCourse(courseId);
      if (!course) throw new NotFoundError("Course not found");
      assertValidVariant(input.variant, course.variants);
      const added = await courses.addEnrollment({
        id: newId("enr"),
        courseId,
        partyId: input.partyId,
        variant: input.variant,
        priceCents: input.priceCents,
      });
      const participants = await courses.listCourseEnrollments(courseId);
      if (added) return participants;
      if (participants.some((row) => row.partyId === input.partyId)) {
        throw new ConflictError("This person is already enrolled in this course");
      }
      throw new NotFoundError("Person not found");
    },

    /**
     * Charges someone on the roster for the course: their own price, or else what the recipe finds.
     * One key per enrolment, so asking again (a double tap, a lost response) never charges twice.
     */
    async chargeParticipant(courseId: string, enrollmentId: string) {
      authorize(actor, "courses:manage", organization);
      const course = await courses.getCourse(courseId);
      if (!course) throw new NotFoundError("Course not found");
      const idempotencyKey = `enrollment_${enrollmentId}`;
      const charged = await bookkeeping.findOperation({ idempotencyKey });
      if (charged?.status === "voided") throw new ConflictError("That charge was cancelled: add the person again");
      let warnings: string[] = [];
      if (!charged) {
        const participant = (await courses.listCourseEnrollments(courseId)).find((row) => row.id === enrollmentId);
        if (!participant) throw new NotFoundError("Enrollment not found");
        if (participant.sourceOperationId) throw new ConflictError("This enrollment is already charged");
        ({ warnings } = await submit({
          recipeId: "course_enrollment",
          idempotencyKey,
          input: {
            member: participant.partyId,
            course: courseId,
            date: course.startDate ?? todayInTimeZone((await profile.getProfile()).timeZone),
            ...(participant.variant ? { variant: participant.variant } : {}),
            ...(participant.priceCents === null ? {} : { overrideAmount: participant.priceCents }),
          },
        }));
      }
      return { participants: await courses.listCourseEnrollments(courseId), warnings };
    },

    async removeParticipant(courseId: string, enrollmentId: string) {
      authorize(actor, "courses:manage", organization);
      const course = await courses.getCourse(courseId);
      if (!course) throw new NotFoundError("Course not found");
      const removed = await courses.removeUnbilledEnrollment(courseId, enrollmentId);
      if (!removed) {
        const current = await courses.listCourseEnrollments(courseId);
        const found = current.find((row) => row.id === enrollmentId);
        if (!found) throw new NotFoundError("Enrollment not found");
        throw new ValidationError("A charged enrollment cannot be removed directly; void its operation instead");
      }
      return courses.listCourseEnrollments(courseId);
    },
  };
}
