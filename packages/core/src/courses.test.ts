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
        startDate: values.startDate,
        active: values.active,
        templateId: values.templateId,
        templateCode: tpl?.code ?? null,
        templateName: tpl?.name ?? null,
        templateKind: tpl?.kind ?? "standard",
        defaultPriceCode: values.defaultPriceCode ?? tpl?.defaultPriceCode ?? null,
        instancePriceCode: values.defaultPriceCode,
        defaultPriceCents: values.defaultPriceCents,
        defaultAccountCode: tpl?.defaultAccountCode ?? "4030",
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
        startDate: values.startDate,
        active: values.active,
        templateId: values.templateId,
        templateCode: tpl?.code ?? null,
        templateName: tpl?.name ?? null,
        templateKind: tpl?.kind ?? "standard",
        defaultPriceCode: values.defaultPriceCode ?? tpl?.defaultPriceCode ?? null,
        instancePriceCode: values.defaultPriceCode,
        defaultPriceCents: values.defaultPriceCents,
        defaultAccountCode: tpl?.defaultAccountCode ?? "4030",
        participantCount: participants.length,
      };
      courses.push(created);
      for (const p of participants) {
        enrollments.push({
          id: p.id,
          courseId,
          partyId: p.partyId,
          partyName: p.partyId,
          track: p.track,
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
      enrollments.push({
        id: input.id,
        courseId: input.courseId,
        partyId: input.partyId,
        partyName: input.partyId,
        track: input.track,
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
          track: e.track,
          priceCents: e.priceCents,
          sourceOperationId: e.sourceOperationId,
        })),
    // Helper hook for testing billed refusal:
    __markBilled: (enrollmentId: string) => {
      const found = enrollments.find((e) => e.id === enrollmentId);
      if (found) found.sourceOperationId = "opr_1";
    },
  } as CoursesRepo & { __markBilled: (id: string) => void };
}

describe("courses service", () => {
  test("creates templates, instantiates courses with price override & participants, and manages roster", async () => {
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
      code: "PATENTE",
      name: "Patente nautica",
      kind: "patente",
      priceTag: "patente",
      defaultPriceCode: null,
      defaultAccountCode: "4020",
      active: true,
    });
    expect(template.kind).toBe("patente");

    await expect(
      service.saveTemplate({
        code: "PATENTE",
        name: "Duplicate",
        kind: "standard",
        priceTag: "corso",
        defaultPriceCode: null,
        defaultAccountCode: "4030",
        active: true,
      }),
    ).rejects.toThrow(ConflictError);

    const { course, participants } = await service.instantiateCourse({
      templateId: template.id,
      code: "PAT-2026-10",
      name: "Patente ottobre 2026",
      startDate: "2026-10-01",
      defaultPriceCode: null,
      defaultPriceCents: null,
      participants: [{ partyId: "pty_anna", track: "entro_motore", priceCents: 65_000 }],
    });
    expect(course.templateKind).toBe("patente");
    expect(course.defaultAccountCode).toBe("4020");
    expect(participants).toHaveLength(1);
    expect(participants[0]?.track).toBe("entro_motore");

    await expect(
      service.addParticipant(course.id, { partyId: "pty_anna", track: null, priceCents: null }),
    ).rejects.toThrow(ConflictError);

    const afterAdd = await service.addParticipant(course.id, {
      partyId: "pty_bruno",
      track: "ext_entro_motore_to_oltre_vela",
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
