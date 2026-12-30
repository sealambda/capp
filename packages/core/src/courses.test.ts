import { describe, expect, test } from "vitest";
import {
  type Course,
  type CourseParticipant,
  type CoursesRepo,
  type CourseTemplate,
  createCoursesService,
} from "./courses.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import type { Actor } from "./rbac.ts";

const actor = (role: Actor["role"]): Actor => ({
  userId: "usr_1",
  organizationId: "org_1",
  role,
  scopes: ["*"],
  channel: "ui",
});

function memoryCoursesRepo(): CoursesRepo {
  const templates: CourseTemplate[] = [];
  const courses: Course[] = [];
  const enrollments: (CourseParticipant & { courseId: string })[] = [];

  return {
    listTemplates: async () => [...templates],
    getTemplate: async (id) => templates.find((t) => t.id === id) ?? null,
    saveTemplate: async ({ id, ...values }) => {
      if (id) {
        const idx = templates.findIndex((t) => t.id === id);
        if (idx === -1) return null;
        templates[idx] = { id, ...values };
        return templates[idx];
      }
      const created: CourseTemplate = { id: `ctp_${templates.length + 1}`, ...values };
      templates.push(created);
      return created;
    },
    listCourses: async () =>
      courses.map((c) => ({ ...c, participantCount: enrollments.filter((e) => e.courseId === c.id).length })),
    getCourse: async (id) => {
      const found = courses.find((c) => c.id === id);
      if (!found) return null;
      return { ...found, participantCount: enrollments.filter((e) => e.courseId === id).length };
    },
    saveCourse: async ({ id, ...values }) => {
      const tpl = templates.find((t) => t.id === values.templateId);
      const next: Course = {
        id: id ?? `crs_${courses.length + 1}`,
        code: values.code,
        name: values.name,
        kind: values.kind,
        beneficiaryPartyId: values.beneficiaryPartyId,
        startDate: values.startDate,
        active: values.active,
        templateId: values.templateId,
        templateCode: tpl?.code ?? null,
        templateName: tpl?.name ?? null,
        defaultPriceCode: values.defaultPriceCode ?? tpl?.defaultPriceCode ?? null,
        instancePriceCode: values.defaultPriceCode,
        defaultPriceCents: values.defaultPriceCents,
        defaultAccountCode: tpl?.defaultAccountCode ?? null,
        variants: tpl?.variants ?? [],
        includedOutings: tpl?.includedOutings ?? 0,
        outingGrants: tpl?.outingGrants ?? [],
        participantCount: 0,
      };
      if (id) {
        const idx = courses.findIndex((c) => c.id === id);
        if (idx === -1) return null;
        courses[idx] = next;
      } else courses.push(next);
      return next;
    },
    instantiateCourse: async (courseId, values, participants) => {
      const tpl = templates.find((t) => t.id === values.templateId);
      const created: Course = {
        id: courseId,
        code: values.code,
        name: values.name,
        kind: values.kind,
        beneficiaryPartyId: values.beneficiaryPartyId,
        startDate: values.startDate,
        active: values.active,
        templateId: values.templateId,
        templateCode: tpl?.code ?? null,
        templateName: tpl?.name ?? null,
        defaultPriceCode: values.defaultPriceCode ?? tpl?.defaultPriceCode ?? null,
        instancePriceCode: values.defaultPriceCode,
        defaultPriceCents: values.defaultPriceCents,
        defaultAccountCode: tpl?.defaultAccountCode ?? null,
        variants: tpl?.variants ?? [],
        includedOutings: tpl?.includedOutings ?? 0,
        outingGrants: tpl?.outingGrants ?? [],
        participantCount: participants.length,
      };
      courses.push(created);
      for (const p of participants) {
        enrollments.push({
          id: p.id,
          courseId,
          partyId: p.partyId,
          partyName: p.partyId,
          variant: p.variant,
          variantName: tpl?.variants.find((v) => v.code === p.variant)?.name ?? null,
          priceCents: p.priceCents,
          sourceOperationId: null,
          createdAt: Date.now(),
        });
      }
      return created;
    },
    listCourseEnrollments: async (courseId) => enrollments.filter((e) => e.courseId === courseId),
    countParties: async (partyIds) => partyIds.length,
    addEnrollment: async (input) => {
      if (enrollments.some((e) => e.courseId === input.courseId && e.partyId === input.partyId)) return false;
      const course = courses.find((c) => c.id === input.courseId);
      enrollments.push({
        id: input.id,
        courseId: input.courseId,
        partyId: input.partyId,
        partyName: input.partyId,
        variant: input.variant,
        variantName: course?.variants.find((v) => v.code === input.variant)?.name ?? null,
        priceCents: input.priceCents,
        sourceOperationId: null,
        createdAt: Date.now(),
      });
      return true;
    },
    removeUnbilledEnrollment: async (courseId, enrollmentId) => {
      const idx = enrollments.findIndex(
        (e) => e.courseId === courseId && e.id === enrollmentId && e.sourceOperationId === null,
      );
      if (idx === -1) return false;
      enrollments.splice(idx, 1);
      return true;
    },
    listEnrollments: async (partyId) =>
      enrollments
        .filter((e) => e.partyId === partyId)
        .map((e) => ({
          id: e.id,
          courseId: e.courseId,
          courseName: courses.find((c) => c.id === e.courseId)?.name ?? "",
          startDate: courses.find((c) => c.id === e.courseId)?.startDate ?? null,
          variant: e.variant,
          variantName: e.variantName,
          priceCents: e.priceCents,
          sourceOperationId: e.sourceOperationId,
        })),
    outingsLeft: async () => ({}),
    outingBalances: async () => ({}),
    // Helper hook for testing billed refusal:
    __markBilled: (enrollmentId: string) => {
      const found = enrollments.find((e) => e.id === enrollmentId);
      if (found) found.sourceOperationId = "opr_1";
    },
  } as CoursesRepo & { __markBilled: (id: string) => void };
}

describe("courses service", () => {
  test("creates templates with custom variants, instantiates courses, and manages roster", async () => {
    let seq = 0;
    const repo = memoryCoursesRepo();
    const service = createCoursesService({
      actor: actor("admin"),
      courses: repo,
      newId: (p) => `${p}_${++seq}`,
      // Charging is covered against the real ledger, in apps/web/test/courses-and-preferences.test.ts.
      bookkeeping: { findOperation: async () => undefined },
      submit: () => Promise.reject(new Error("not used")),
      profile: { getProfile: () => Promise.reject(new Error("not used")) },
    });

    const template = await service.saveTemplate({
      code: "CLIMBING",
      name: "Climbing school",
      defaultPriceCode: null,
      defaultAccountCode: "4020",
      variants: [
        { code: "beginner", name: "Beginner", priceCode: "CLIMB-BEG" },
        { code: "lead", name: "Lead climbing", priceCode: "CLIMB-LEAD" },
      ],
      includedOutings: 0,
      outingGrants: [],
      active: true,
    });
    expect(template.variants).toHaveLength(2);

    await expect(
      service.saveTemplate({
        code: "CLIMBING",
        name: "Duplicate",
        defaultPriceCode: null,
        defaultAccountCode: "4030",
        variants: [],
        includedOutings: 0,
        outingGrants: [],
        active: true,
      }),
    ).rejects.toThrow(ConflictError);

    // Rejects unknown variant on instantiation.
    await expect(
      service.instantiateCourse({
        templateId: template.id,
        code: "CLIMB-BAD",
        name: "Bad variant",
        kind: "course",
        beneficiaryPartyId: null,
        startDate: "2026-10-01",
        defaultPriceCode: null,
        defaultPriceCents: null,
        participants: [{ partyId: "pty_anna", variant: "unknown", priceCents: null }],
      }),
    ).rejects.toThrow(ValidationError);

    const { course, participants } = await service.instantiateCourse({
      templateId: template.id,
      code: "CLIMB-2026-10",
      name: "Climbing October 2026",
      kind: "course",
      beneficiaryPartyId: null,
      startDate: "2026-10-01",
      defaultPriceCode: null,
      defaultPriceCents: null,
      participants: [{ partyId: "pty_anna", variant: "beginner", priceCents: 65_000 }],
    });
    expect(course.variants).toHaveLength(2);
    expect(course.defaultAccountCode).toBe("4020");
    expect(participants).toHaveLength(1);
    expect(participants[0]?.variant).toBe("beginner");
    expect(participants[0]?.variantName).toBe("Beginner");

    await expect(
      service.addParticipant(course.id, { partyId: "pty_anna", variant: null, priceCents: null }),
    ).rejects.toThrow(ConflictError);

    await expect(
      service.addParticipant(course.id, { partyId: "pty_bruno", variant: "not_a_variant", priceCents: null }),
    ).rejects.toThrow(ValidationError);

    const afterAdd = await service.addParticipant(course.id, {
      partyId: "pty_bruno",
      variant: "lead",
      priceCents: null,
    });
    expect(afterAdd).toHaveLength(2);

    const annaEnrollmentId = participants[0]?.id ?? "";
    const afterRemove = await service.removeParticipant(course.id, annaEnrollmentId);
    expect(afterRemove).toHaveLength(1);

    const brunoEnrollmentId = afterAdd[1]?.id ?? "";
    (repo as unknown as { __markBilled: (id: string) => void }).__markBilled(brunoEnrollmentId);
    await expect(service.removeParticipant(course.id, brunoEnrollmentId)).rejects.toThrow(ValidationError);
    await expect(service.removeParticipant(course.id, "enr_missing")).rejects.toThrow(NotFoundError);
  });
});
