import { and, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { Db } from "../index.ts";
import { crsCourses, crsCourseTemplates, crsEnrollments, dirParties } from "../schema.ts";

type CourseValues = Pick<
  typeof crsCourses.$inferSelect,
  "code" | "name" | "startDate" | "active" | "templateId" | "defaultPriceCode" | "defaultPriceCents"
>;
type TemplateValues = Pick<
  typeof crsCourseTemplates.$inferSelect,
  "code" | "name" | "kind" | "priceTag" | "defaultPriceCode" | "defaultAccountCode" | "active"
>;

const templateColumns = {
  id: crsCourseTemplates.id,
  code: crsCourseTemplates.code,
  name: crsCourseTemplates.name,
  kind: crsCourseTemplates.kind,
  priceTag: crsCourseTemplates.priceTag,
  defaultPriceCode: crsCourseTemplates.defaultPriceCode,
  defaultAccountCode: crsCourseTemplates.defaultAccountCode,
  active: crsCourseTemplates.active,
};

const participantCount = sql<number>`(select count(*) from crs_enrollments e where e.organization_id = ${crsCourses.organizationId} and e.course_id = crs_courses.id and e.status = 'active')`;

const courseJoinColumns = {
  id: crsCourses.id,
  code: crsCourses.code,
  name: crsCourses.name,
  startDate: crsCourses.startDate,
  active: crsCourses.active,
  templateId: crsCourses.templateId,
  templateCode: crsCourseTemplates.code,
  templateName: crsCourseTemplates.name,
  templateKind: crsCourseTemplates.kind,
  instancePriceCode: crsCourses.defaultPriceCode,
  templatePriceCode: crsCourseTemplates.defaultPriceCode,
  defaultPriceCents: crsCourses.defaultPriceCents,
  templateAccountCode: crsCourseTemplates.defaultAccountCode,
  participantCount,
};

type JoinedCourseRow = {
  id: string;
  code: string;
  name: string;
  startDate: string | null;
  active: boolean;
  templateId: string | null;
  templateCode: string | null;
  templateName: string | null;
  templateKind: "standard" | "patente" | null;
  instancePriceCode: string | null;
  templatePriceCode: string | null;
  defaultPriceCents: number | null;
  templateAccountCode: string | null;
  participantCount: number;
};

const toCourseView = (row: JoinedCourseRow) => ({
  id: row.id,
  code: row.code,
  name: row.name,
  startDate: row.startDate,
  active: row.active,
  templateId: row.templateId,
  templateCode: row.templateCode,
  templateName: row.templateName,
  templateKind: row.templateKind ?? ("standard" as const),
  defaultPriceCode: row.instancePriceCode ?? row.templatePriceCode ?? null,
  instancePriceCode: row.instancePriceCode,
  defaultPriceCents: row.defaultPriceCents,
  defaultAccountCode: row.templateAccountCode ?? "4030",
  participantCount: Number(row.participantCount ?? 0),
});

/** Tenant-scoped course template, instance, and enrollment queries. Implements `CoursesRepo`. */
export function createCoursesRepo(db: Db, organizationId: string) {
  const inCourses = eq(crsCourses.organizationId, organizationId);
  const inTemplates = eq(crsCourseTemplates.organizationId, organizationId);
  const inEnrollments = eq(crsEnrollments.organizationId, organizationId);

  const selectJoinedCourse = () =>
    db
      .select(courseJoinColumns)
      .from(crsCourses)
      .leftJoin(
        crsCourseTemplates,
        and(eq(crsCourseTemplates.id, crsCourses.templateId), eq(crsCourseTemplates.organizationId, organizationId)),
      );

  const getCourse = async (courseId: string) => {
    const row = await selectJoinedCourse()
      .where(and(inCourses, eq(crsCourses.id, courseId)))
      .get();
    return row ? toCourseView(row) : null;
  };

  return {
    listTemplates: () =>
      db.select(templateColumns).from(crsCourseTemplates).where(inTemplates).orderBy(crsCourseTemplates.code),

    getTemplate: async (templateId: string) =>
      (await db
        .select(templateColumns)
        .from(crsCourseTemplates)
        .where(and(inTemplates, eq(crsCourseTemplates.id, templateId)))
        .get()) ?? null,

    saveTemplate: async ({ id, ...values }: TemplateValues & { id?: string | undefined }) =>
      (id
        ? await db
            .update(crsCourseTemplates)
            .set(values)
            .where(and(inTemplates, eq(crsCourseTemplates.id, id)))
            .returning(templateColumns)
            .get()
        : await db
            .insert(crsCourseTemplates)
            .values({ ...values, organizationId })
            .returning(templateColumns)
            .get()) ?? null,

    getCourse,

    /** Every course instance by code, past ones included. */
    listCourses: async () => (await selectJoinedCourse().where(inCourses).orderBy(crsCourses.code)).map(toCourseView),

    /** Adds a course instance, or changes the one with `id` (`null`: no such id). */
    async saveCourse({ id, ...values }: CourseValues & { id?: string | undefined }) {
      const saved = id
        ? await db
            .update(crsCourses)
            .set(values)
            .where(and(inCourses, eq(crsCourses.id, id)))
            .returning({ id: crsCourses.id })
            .get()
        : await db
            .insert(crsCourses)
            .values({ ...values, organizationId })
            .returning({ id: crsCourses.id })
            .get();
      return saved ? getCourse(saved.id) : null;
    },

    /** Atomically inserts a course instance and any initial unbilled participant rows. */
    async instantiateCourse(
      courseId: string,
      values: CourseValues,
      participants: { id: string; partyId: string; track: string | null; priceCents: number | null }[],
    ) {
      const statements = [
        db.insert(crsCourses).values({ id: courseId, ...values, organizationId }),
        ...participants.map((p) =>
          db.insert(crsEnrollments).values({
            id: p.id,
            organizationId,
            courseId,
            partyId: p.partyId,
            track: p.track,
            priceCents: p.priceCents,
            sourceOperationId: null,
          }),
        ),
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      const created = await getCourse(courseId);
      if (!created) throw new Error(`Failed to load instantiated course ${courseId}`);
      return created;
    },

    /** Active participants of a course instance. */
    listCourseEnrollments: (courseId: string) =>
      db
        .select({
          id: crsEnrollments.id,
          partyId: crsEnrollments.partyId,
          partyName: dirParties.displayName,
          track: crsEnrollments.track,
          priceCents: crsEnrollments.priceCents,
          sourceOperationId: crsEnrollments.sourceOperationId,
          createdAt: crsEnrollments.createdAt,
        })
        .from(crsEnrollments)
        .innerJoin(
          dirParties,
          and(eq(dirParties.id, crsEnrollments.partyId), eq(dirParties.organizationId, organizationId)),
        )
        .where(and(inEnrollments, eq(crsEnrollments.courseId, courseId), eq(crsEnrollments.status, "active")))
        .orderBy(dirParties.displayName, crsEnrollments.createdAt),

    /** How many of these ids are parties of this organization. */
    countParties: (partyIds: string[]) =>
      db.$count(dirParties, and(eq(dirParties.organizationId, organizationId), inArray(dirParties.id, partyIds))),

    /**
     * Adds an unbilled participant row to a course instance. Checked by the insert itself: `false`
     * when the party is not in this organization, or already on the course.
     */
    addEnrollment: async (input: {
      id: string;
      courseId: string;
      partyId: string;
      track: string | null;
      priceCents: number | null;
    }) => {
      const enrolled = db
        .select({ id: crsEnrollments.id })
        .from(crsEnrollments)
        .where(
          and(
            inEnrollments,
            eq(crsEnrollments.courseId, input.courseId),
            eq(crsEnrollments.partyId, input.partyId),
            eq(crsEnrollments.status, "active"),
          ),
        );
      const added = await db
        .insert(crsEnrollments)
        .select(
          db
            .select({
              id: sql<string>`${input.id}`.as("id"),
              organizationId: dirParties.organizationId,
              partyId: dirParties.id,
              courseId: sql<string>`${input.courseId}`.as("course_id"),
              track: sql<string | null>`${input.track}`.as("track"),
              priceCents: sql<number | null>`${input.priceCents}`.as("price_cents"),
              sourceOperationId: sql<string | null>`null`.as("source_operation_id"),
              status: sql<"active">`'active'`.as("status"),
              createdAt: sql<number>`${Date.now()}`.as("created_at"),
            })
            .from(dirParties)
            .where(
              and(eq(dirParties.organizationId, organizationId), eq(dirParties.id, input.partyId), notExists(enrolled)),
            ),
        )
        .returning({ id: crsEnrollments.id });
      return added.length > 0;
    },

    /** Deletes an enrollment only if it has not been billed yet (`source_operation_id is null`). */
    removeUnbilledEnrollment: async (courseId: string, enrollmentId: string) =>
      (
        await db
          .delete(crsEnrollments)
          .where(
            and(
              inEnrollments,
              eq(crsEnrollments.courseId, courseId),
              eq(crsEnrollments.id, enrollmentId),
              isNull(crsEnrollments.sourceOperationId),
            ),
          )
          .returning({ id: crsEnrollments.id })
      ).length > 0,

    /** The courses a party is enrolled in, newest enrolment first. */
    listEnrollments: (partyId: string) =>
      db
        .select({
          id: crsEnrollments.id,
          courseId: crsCourses.id,
          courseName: crsCourses.name,
          startDate: crsCourses.startDate,
          track: crsEnrollments.track,
          priceCents: crsEnrollments.priceCents,
          sourceOperationId: crsEnrollments.sourceOperationId,
        })
        .from(crsEnrollments)
        .innerJoin(crsCourses, eq(crsCourses.id, crsEnrollments.courseId))
        .where(and(inEnrollments, eq(crsEnrollments.partyId, partyId), eq(crsEnrollments.status, "active")))
        .orderBy(sql`${crsEnrollments.createdAt} desc`),
  };
}
