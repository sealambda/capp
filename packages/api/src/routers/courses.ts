import {
  courseInput,
  courseParticipantInput,
  courseTemplateInput,
  courseVariantSchema,
  instantiateCourseInput,
} from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { createServices } from "./services.ts";

const tags = ["Courses"];
const path = "/orgs/{orgSlug}/courses";

const outingGrantOutput = z.object({
  bucket: z.string(),
  count: z.number().int(),
  faceValueCents: z.number().int().nullable(),
});

export const outingBucketBalanceOutput = z.object({
  bucket: z.string(),
  granted: z.number().int(),
  used: z.number().int(),
  revoked: z.number().int(),
  remaining: z.number().int(),
  grants: z.array(
    z.object({
      courseId: z.string().nullable(),
      courseName: z.string().nullable(),
      enrollmentId: z.string().nullable(),
      granted: z.number().int(),
      used: z.number().int(),
      revoked: z.number().int(),
      remaining: z.number().int(),
      unitValueCents: z.number().int().nullable(),
    }),
  ),
});

const templateOutput = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  defaultPriceCode: z.string().nullable(),
  defaultAccountCode: z.string(),
  variants: z.array(courseVariantSchema),
  includedOutings: z.number().int(),
  outingGrants: z.array(outingGrantOutput),
  active: z.boolean(),
});

const courseOutput = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(["course", "project"]),
  beneficiaryPartyId: z.string().nullable(),
  startDate: z.string().nullable(),
  active: z.boolean(),
  templateId: z.string().nullable(),
  templateCode: z.string().nullable(),
  templateName: z.string().nullable(),
  defaultPriceCode: z.string().nullable(),
  instancePriceCode: z.string().nullable(),
  defaultPriceCents: z.number().int().nullable(),
  defaultAccountCode: z.string().nullable(),
  variants: z.array(courseVariantSchema),
  includedOutings: z.number().int(),
  outingGrants: z.array(outingGrantOutput),
  participantCount: z.number().int(),
});

const participantOutput = z.object({
  id: z.string(),
  partyId: z.string(),
  partyName: z.string(),
  variant: z.string().nullable(),
  variantName: z.string().nullable(),
  priceCents: z.number().int().nullable(),
  sourceOperationId: z.string().nullable(),
  createdAt: z.number(),
});

const courseDetailOutput = z.object({
  course: courseOutput,
  participants: z.array(participantOutput),
});

const courses = orgProcedure.use(({ context, next }) =>
  next({ context: { courses: createServices(context).courses } }),
);

export const coursesRouter = {
  /** Every course template in the catalog. */
  listTemplates: courses
    .route({ method: "GET", path: `${path}/templates`, tags })
    .input(orgInput)
    .output(z.array(templateOutput))
    .handler(({ context }) => context.courses.listTemplates()),
  /** Adds a course template, or edits the one whose `id` is given. */
  saveTemplate: courses
    .route({ method: "POST", path: `${path}/templates`, tags })
    .input(orgInput.extend(courseTemplateInput.shape))
    .output(templateOutput)
    .handler(({ context, input: { orgSlug: _, ...template } }) => context.courses.saveTemplate(template)),

  /** How many outings a person has already paid for with a course, and not used yet. */
  outingsLeft: courses
    .route({ method: "GET", path: `${path}/outings-left/{partyId}`, tags })
    .input(orgInput.extend({ partyId: z.string().min(1).max(64) }))
    .output(z.number().int())
    .handler(({ context, input }) => context.courses.outingsLeft(input.partyId)),

  /** Typed outing credit balances for one or more parties. */
  outingBalances: courses
    .route({ method: "POST", path: `${path}/outing-balances`, tags })
    .input(orgInput.extend({ partyIds: z.array(z.string().min(1).max(64)).max(100) }))
    .output(z.record(z.string(), z.array(outingBucketBalanceOutput)))
    .handler(({ context, input }) => context.courses.outingBalances(input.partyIds)),

  /** Every course instance, past ones included. */
  listCourses: courses
    .route({ method: "GET", path, tags })
    .input(orgInput)
    .output(z.array(courseOutput))
    .handler(({ context }) => context.courses.listCourses()),
  /** A single course instance with its enrolled participants. */
  getCourse: courses
    .route({ method: "GET", path: `${path}/{id}`, tags })
    .input(orgInput.extend({ id: z.string().min(1).max(64) }))
    .output(courseDetailOutput)
    .handler(({ context, input }) => context.courses.getCourseDetail(input.id)),
  /** Adds a course instance, or changes the one whose `id` is given. */
  saveCourse: courses
    .route({ method: "POST", path, tags })
    .input(orgInput.extend(courseInput.shape))
    .output(courseOutput)
    .handler(({ context, input: { orgSlug: _, ...course } }) => context.courses.saveCourse(course)),
  /** Instantiates a course edition (optionally from a template) with initial unbilled participants. */
  instantiateCourse: courses
    .route({ method: "POST", path: `${path}/instantiate`, successStatus: 201, tags })
    .input(orgInput.extend(instantiateCourseInput.shape))
    .output(courseDetailOutput)
    .handler(({ context, input: { orgSlug: _, ...instance } }) => context.courses.instantiateCourse(instance)),
  /** Adds an unbilled participant to a course instance roster. */
  addParticipant: courses
    .route({ method: "POST", path: `${path}/{id}/participants`, successStatus: 201, tags })
    .input(orgInput.extend({ id: z.string().min(1).max(64), ...courseParticipantInput.shape }))
    .output(z.array(participantOutput))
    .handler(({ context, input: { orgSlug: _, id, ...participant } }) =>
      context.courses.addParticipant(id, participant),
    ),
  /** Charges a participant for the course. Safe to repeat: an enrolment is charged once. */
  chargeParticipant: courses
    .route({ method: "POST", path: `${path}/{id}/participants/{enrollmentId}/charge`, tags })
    .input(orgInput.extend({ id: z.string().min(1).max(64), enrollmentId: z.string().min(1).max(64) }))
    .output(z.object({ participants: z.array(participantOutput), warnings: z.array(z.string()) }))
    .handler(({ context, input }) => context.courses.chargeParticipant(input.id, input.enrollmentId)),
  /** Removes an unbilled participant from a course instance roster. */
  removeParticipant: courses
    .route({ method: "DELETE", path: `${path}/{id}/participants/{enrollmentId}`, tags })
    .input(orgInput.extend({ id: z.string().min(1).max(64), enrollmentId: z.string().min(1).max(64) }))
    .output(z.array(participantOutput))
    .handler(({ context, input }) => context.courses.removeParticipant(input.id, input.enrollmentId)),
};
