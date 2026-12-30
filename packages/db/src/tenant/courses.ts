import { and, desc, eq, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import type { Db } from "../index.ts";
import { crsCourses, crsCourseTemplates, crsEnrollments, crsOutingCredits, dirParties } from "../schema.ts";

type Variant = { code: string; name: string; priceCode: string | null };
type OutingGrant = { bucket: string; count: number; faceValueCents: number | null };

type CourseValues = Pick<
  typeof crsCourses.$inferSelect,
  | "code"
  | "name"
  | "kind"
  | "beneficiaryPartyId"
  | "startDate"
  | "active"
  | "templateId"
  | "defaultPriceCode"
  | "defaultPriceCents"
>;
type TemplateInput = {
  id?: string | undefined;
  code: string;
  name: string;
  defaultPriceCode: string | null;
  defaultAccountCode: string;
  variants: Variant[];
  outingGrants: OutingGrant[];
  active: boolean;
};

const parseArray = <T>(raw: string | null | undefined): T[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
};

const variantNameOf = (variantsJson: string | null | undefined, code: string | null) => {
  if (!code) return null;
  return parseArray<Variant>(variantsJson).find((v) => v.code === code)?.name ?? code;
};

const templateColumns = {
  id: crsCourseTemplates.id,
  code: crsCourseTemplates.code,
  name: crsCourseTemplates.name,
  defaultPriceCode: crsCourseTemplates.defaultPriceCode,
  defaultAccountCode: crsCourseTemplates.defaultAccountCode,
  variantsJson: crsCourseTemplates.variantsJson,
  includedOutings: crsCourseTemplates.includedOutings,
  outingGrantsJson: crsCourseTemplates.outingGrantsJson,
  active: crsCourseTemplates.active,
};

type TemplateRow = {
  id: string;
  code: string;
  name: string;
  defaultPriceCode: string | null;
  defaultAccountCode: string;
  variantsJson: string;
  includedOutings: number;
  outingGrantsJson: string;
  active: boolean;
};

const grantsOf = (
  outingGrantsJson: string | null | undefined,
  includedOutings: number | null | undefined,
): OutingGrant[] => {
  const parsed = parseArray<OutingGrant>(outingGrantsJson);
  if (parsed.length > 0) return parsed;
  return (includedOutings ?? 0) > 0 ? [{ bucket: "generic", count: includedOutings ?? 0, faceValueCents: null }] : [];
};

const toTemplateView = (row: TemplateRow) => {
  const outingGrants = grantsOf(row.outingGrantsJson, row.includedOutings);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    defaultPriceCode: row.defaultPriceCode,
    defaultAccountCode: row.defaultAccountCode,
    variants: parseArray<Variant>(row.variantsJson),
    includedOutings: outingGrants.reduce((total, grant) => total + grant.count, 0),
    outingGrants,
    active: row.active,
  };
};

/** People, not enrolments: a course paid in two halves is two of those. */
const participantCount = sql<number>`(select count(distinct e.party_id) from crs_enrollments e where e.organization_id = ${crsCourses.organizationId} and e.course_id = crs_courses.id and e.status = 'active')`;

const courseJoinColumns = {
  id: crsCourses.id,
  code: crsCourses.code,
  name: crsCourses.name,
  kind: crsCourses.kind,
  beneficiaryPartyId: crsCourses.beneficiaryPartyId,
  startDate: crsCourses.startDate,
  active: crsCourses.active,
  templateId: crsCourses.templateId,
  templateCode: crsCourseTemplates.code,
  templateName: crsCourseTemplates.name,
  instancePriceCode: crsCourses.defaultPriceCode,
  templatePriceCode: crsCourseTemplates.defaultPriceCode,
  defaultPriceCents: crsCourses.defaultPriceCents,
  templateAccountCode: crsCourseTemplates.defaultAccountCode,
  templateVariantsJson: crsCourseTemplates.variantsJson,
  templateIncludedOutings: crsCourseTemplates.includedOutings,
  templateOutingGrantsJson: crsCourseTemplates.outingGrantsJson,
  participantCount,
};

type JoinedCourseRow = {
  id: string;
  code: string;
  name: string;
  kind: "course" | "project";
  beneficiaryPartyId: string | null;
  startDate: string | null;
  active: boolean;
  templateId: string | null;
  templateCode: string | null;
  templateName: string | null;
  instancePriceCode: string | null;
  templatePriceCode: string | null;
  defaultPriceCents: number | null;
  templateAccountCode: string | null;
  templateVariantsJson: string | null;
  templateIncludedOutings: number | null;
  templateOutingGrantsJson: string | null;
  participantCount: number;
};

const toCourseView = (row: JoinedCourseRow) => {
  const outingGrants = grantsOf(row.templateOutingGrantsJson, row.templateIncludedOutings);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    beneficiaryPartyId: row.beneficiaryPartyId,
    startDate: row.startDate,
    active: row.active,
    templateId: row.templateId,
    templateCode: row.templateCode,
    templateName: row.templateName,
    defaultPriceCode: row.instancePriceCode ?? row.templatePriceCode ?? null,
    instancePriceCode: row.instancePriceCode,
    defaultPriceCents: row.defaultPriceCents,
    defaultAccountCode: row.templateAccountCode ?? null,
    variants: parseArray<Variant>(row.templateVariantsJson),
    includedOutings: outingGrants.reduce((total, grant) => total + grant.count, 0),
    outingGrants,
    participantCount: Number(row.participantCount ?? 0),
  };
};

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
    listTemplates: async () =>
      (
        await db.select(templateColumns).from(crsCourseTemplates).where(inTemplates).orderBy(crsCourseTemplates.code)
      ).map(toTemplateView),

    getTemplate: async (templateId: string) => {
      const row = await db
        .select(templateColumns)
        .from(crsCourseTemplates)
        .where(and(inTemplates, eq(crsCourseTemplates.id, templateId)))
        .get();
      return row ? toTemplateView(row) : null;
    },

    saveTemplate: async ({ id, variants, outingGrants, ...rest }: TemplateInput) => {
      const normalized = outingGrants.filter((grant) => grant.count > 0);
      const values = {
        ...rest,
        variantsJson: JSON.stringify(variants),
        outingGrantsJson: JSON.stringify(normalized),
        includedOutings: normalized.reduce((total, grant) => total + grant.count, 0),
      };
      const row = id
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
            .get();
      return row ? toTemplateView(row) : null;
    },

    getCourse,

    /** Every course instance, the latest to start first and those without a date last. */
    listCourses: async () =>
      (await selectJoinedCourse().where(inCourses).orderBy(desc(crsCourses.startDate), crsCourses.code)).map(
        toCourseView,
      ),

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
      participants: { id: string; partyId: string; variant: string | null; priceCents: number | null }[],
    ) {
      const statements = [
        db.insert(crsCourses).values({ id: courseId, ...values, organizationId }),
        ...participants.map((p) =>
          db.insert(crsEnrollments).values({
            id: p.id,
            organizationId,
            courseId,
            partyId: p.partyId,
            variant: p.variant,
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
    listCourseEnrollments: async (courseId: string) => {
      const rows = await db
        .select({
          id: crsEnrollments.id,
          partyId: crsEnrollments.partyId,
          partyName: dirParties.displayName,
          variant: crsEnrollments.variant,
          variantsJson: crsCourseTemplates.variantsJson,
          priceCents: crsEnrollments.priceCents,
          sourceOperationId: crsEnrollments.sourceOperationId,
          createdAt: crsEnrollments.createdAt,
        })
        .from(crsEnrollments)
        .innerJoin(
          dirParties,
          and(eq(dirParties.id, crsEnrollments.partyId), eq(dirParties.organizationId, organizationId)),
        )
        .innerJoin(crsCourses, eq(crsCourses.id, crsEnrollments.courseId))
        .leftJoin(
          crsCourseTemplates,
          and(eq(crsCourseTemplates.id, crsCourses.templateId), eq(crsCourseTemplates.organizationId, organizationId)),
        )
        .where(and(inEnrollments, eq(crsEnrollments.courseId, courseId), eq(crsEnrollments.status, "active")))
        .orderBy(dirParties.displayName, crsEnrollments.createdAt);
      return rows.map(({ variantsJson, ...row }) => ({
        ...row,
        variantName: variantNameOf(variantsJson, row.variant),
      }));
    },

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
      variant: string | null;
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
              variant: sql<string | null>`${input.variant}`.as("variant"),
              priceCents: sql<number | null>`${input.priceCents}`.as("price_cents"),
              sourceOperationId: sql<string | null>`null`.as("source_operation_id"),
              revokedByOperationId: sql<string | null>`null`.as("revoked_by_operation_id"),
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

    /** How many outings paid for in advance each of these people has left; whoever never had any is left out. */
    outingsLeft: async (partyIds: string[]) => {
      if (partyIds.length === 0) return {};
      const rows = await db
        .select({ partyId: crsOutingCredits.partyId, left: sql<number>`sum(${crsOutingCredits.quantity})` })
        .from(crsOutingCredits)
        .where(
          and(
            eq(crsOutingCredits.organizationId, organizationId),
            inArray(crsOutingCredits.partyId, partyIds),
            eq(crsOutingCredits.status, "active"),
            ne(crsOutingCredits.kind, "charge"),
          ),
        )
        .groupBy(crsOutingCredits.partyId);
      return Object.fromEntries(rows.map((row) => [row.partyId, Number(row.left)]));
    },

    /** Per-party active outing credit buckets, tracking granted, used, revoked and remaining counts. */
    outingBalances: async (partyIds: string[]) => {
      if (partyIds.length === 0) return {};
      const rows = await db
        .select({
          id: crsOutingCredits.id,
          partyId: crsOutingCredits.partyId,
          courseId: crsOutingCredits.courseId,
          enrollmentId: crsOutingCredits.enrollmentId,
          bucket: crsOutingCredits.bucket,
          unitValueCents: crsOutingCredits.unitValueCents,
          kind: crsOutingCredits.kind,
          quantity: crsOutingCredits.quantity,
          createdAt: crsOutingCredits.createdAt,
        })
        .from(crsOutingCredits)
        .where(
          and(
            eq(crsOutingCredits.organizationId, organizationId),
            inArray(crsOutingCredits.partyId, partyIds),
            eq(crsOutingCredits.status, "active"),
          ),
        )
        .orderBy(crsOutingCredits.createdAt, crsOutingCredits.id);

      const courseIds = [...new Set(rows.flatMap((row) => (row.courseId ? [row.courseId] : [])))];
      const courseNames =
        courseIds.length > 0
          ? new Map(
              (
                await db
                  .select({ id: crsCourses.id, name: crsCourses.name })
                  .from(crsCourses)
                  .where(and(inCourses, inArray(crsCourses.id, courseIds)))
              ).map((c) => [c.id, c.name]),
            )
          : new Map<string, string>();

      const byParty = new Map<
        string,
        Map<
          string,
          {
            bucket: string;
            granted: number;
            used: number;
            revoked: number;
            remaining: number;
            grants: {
              courseId: string | null;
              courseName: string | null;
              enrollmentId: string | null;
              granted: number;
              used: number;
              revoked: number;
              remaining: number;
              unitValueCents: number | null;
            }[];
          }
        >
      >();

      for (const row of rows) {
        let partyBuckets = byParty.get(row.partyId);
        if (!partyBuckets) {
          partyBuckets = new Map();
          byParty.set(row.partyId, partyBuckets);
        }
        let state = partyBuckets.get(row.bucket);
        if (!state) {
          state = { bucket: row.bucket, granted: 0, used: 0, revoked: 0, remaining: 0, grants: [] };
          partyBuckets.set(row.bucket, state);
        }
        if (row.kind !== "charge") state.remaining += row.quantity;
        if (row.kind === "grant") {
          state.granted += row.quantity;
          state.grants.push({
            courseId: row.courseId,
            courseName: row.courseId ? (courseNames.get(row.courseId) ?? row.courseId) : null,
            enrollmentId: row.enrollmentId,
            granted: row.quantity,
            used: 0,
            revoked: 0,
            remaining: row.quantity,
            unitValueCents: row.unitValueCents,
          });
        } else if (row.kind === "revoke" || row.kind === "charge") {
          // Charged ones were used: they move from there. One whose outing was voided since is not used any more.
          const from = row.kind === "revoke" ? "remaining" : "used";
          const amount = row.kind === "revoke" ? -row.quantity : Math.min(row.quantity, state.used);
          state.revoked += amount;
          if (row.kind === "charge") state.used -= amount;
          let left = amount;
          const exact = state.grants.filter(
            (g) =>
              (row.enrollmentId ? g.enrollmentId === row.enrollmentId : !row.courseId || g.courseId === row.courseId) &&
              g[from] > 0,
          );
          for (const g of exact.length > 0 ? exact : state.grants) {
            const take = Math.min(left, g[from]);
            g.revoked += take;
            g[from] -= take;
            left -= take;
            if (left === 0) break;
          }
        } else {
          const amount = -row.quantity;
          state.used += amount;
          let left = amount;
          for (const g of state.grants) {
            const take = Math.min(left, g.remaining);
            g.used += take;
            g.remaining -= take;
            left -= take;
            if (left === 0) break;
          }
        }
      }

      return Object.fromEntries([...byParty.entries()].map(([partyId, buckets]) => [partyId, [...buckets.values()]]));
    },

    /** The courses a party is enrolled in, newest enrolment first. */
    listEnrollments: async (partyId: string) => {
      const rows = await db
        .select({
          id: crsEnrollments.id,
          courseId: crsCourses.id,
          courseName: crsCourses.name,
          startDate: crsCourses.startDate,
          variant: crsEnrollments.variant,
          variantsJson: crsCourseTemplates.variantsJson,
          priceCents: crsEnrollments.priceCents,
          sourceOperationId: crsEnrollments.sourceOperationId,
        })
        .from(crsEnrollments)
        .innerJoin(crsCourses, eq(crsCourses.id, crsEnrollments.courseId))
        .leftJoin(
          crsCourseTemplates,
          and(eq(crsCourseTemplates.id, crsCourses.templateId), eq(crsCourseTemplates.organizationId, organizationId)),
        )
        .where(and(inEnrollments, eq(crsEnrollments.partyId, partyId), eq(crsEnrollments.status, "active")))
        .orderBy(sql`${crsEnrollments.createdAt} desc`);
      return rows.map(({ variantsJson, ...row }) => ({
        ...row,
        variantName: variantNameOf(variantsJson, row.variant),
      }));
    },
  };
}
