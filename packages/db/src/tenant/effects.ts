import { and, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { newId } from "../id.ts";
import type { Db } from "../index.ts";
import { crsEnrollments, crsOutingCredits, dirMemberships, dirParties, fltBoatLogs } from "../schema.ts";

/** Records an operation asks the other modules to keep. Structurally `DomainEffect` in `@capp/core`. */
type Effect =
  | {
      type: "membership";
      id: string;
      partyId: string;
      seasonYear: number;
      cardType: (typeof dirMemberships.$inferInsert)["cardType"];
      validFrom: string;
      validTo: string;
      graceUntil: string;
      status: "pending_payment" | "active";
      federationStatus: "not_applicable" | "to_issue" | "issued";
    }
  | {
      type: "issue_card";
      membershipId: string;
      externalCardNumber: string;
      issuedAt: number;
    }
  | {
      type: "enrollment";
      id: string;
      partyId: string;
      courseId: string;
      variant?: string | null;
      priceCents?: number | null;
      outingGrants: { bucket: string; count: number; faceValueCents: number | null }[];
    }
  | {
      type: "cancel_enrollment";
      enrollmentId: string;
      partyId: string;
    }
  | {
      type: "outing_credit_adjustment";
      kind: "revoke" | "charge";
      partyId: string;
      courseId: string | null;
      enrollmentId: string | null;
      bucket: string;
      count: number;
    }
  | {
      type: "boat_log";
      id: string;
      boatId: string;
      date: string;
      instructorPartyId: string;
      activityType: "course" | "maintenance" | "project" | "charter";
      courseId: string | null;
      participantPartyIds: string[];
      parkedPartyIds: string[];
      creditUses: { partyId: string; bucket: string }[];
      notes: string;
    };

/** The card, enrolment, credit and boat-log rows an operation creates, written in the same batch as its journal entry. */
export function effectStatements(
  db: Db,
  organizationId: string,
  sourceOperationId: string,
  effects: Effect[],
): BatchItem<"sqlite">[] {
  const base = { organizationId, sourceOperationId };
  const statements: BatchItem<"sqlite">[] = [];
  for (const effect of effects) {
    if (effect.type === "membership") {
      statements.push(db.insert(dirMemberships).values({ ...base, ...effect }));
    } else if (effect.type === "issue_card") {
      statements.push(
        db
          .update(dirMemberships)
          .set({
            federationStatus: "issued",
            externalCardNumber: effect.externalCardNumber,
            issuedAt: effect.issuedAt,
            issuanceOperationId: sourceOperationId,
          })
          .where(
            and(
              eq(dirMemberships.organizationId, organizationId),
              eq(dirMemberships.id, effect.membershipId),
              eq(dirMemberships.status, "active"),
              inArray(dirMemberships.federationStatus, ["to_issue"]),
            ),
          ),
      );
    } else if (effect.type === "enrollment") {
      // Upgrade any unbilled placeholder row for the same (party, course) rather than duplicating it.
      statements.push(
        db
          .delete(crsEnrollments)
          .where(
            and(
              eq(crsEnrollments.organizationId, organizationId),
              eq(crsEnrollments.partyId, effect.partyId),
              eq(crsEnrollments.courseId, effect.courseId),
              isNull(crsEnrollments.sourceOperationId),
            ),
          ),
        db.insert(crsEnrollments).values({
          ...base,
          id: effect.id,
          partyId: effect.partyId,
          courseId: effect.courseId,
          variant: effect.variant ?? null,
          priceCents: effect.priceCents ?? null,
        }),
      );
      for (const grant of effect.outingGrants) {
        if (grant.count > 0) statements.push(grantOutings(db, base, effect, grant));
      }
    } else if (effect.type === "cancel_enrollment") {
      statements.push(
        db
          .update(crsEnrollments)
          .set({ status: "voided", revokedByOperationId: sourceOperationId })
          .where(
            and(
              eq(crsEnrollments.organizationId, organizationId),
              eq(crsEnrollments.id, effect.enrollmentId),
              eq(crsEnrollments.partyId, effect.partyId),
              eq(crsEnrollments.status, "active"),
            ),
          ),
      );
    } else if (effect.type === "outing_credit_adjustment") {
      if (effect.count > 0) {
        statements.push(
          db.insert(crsOutingCredits).values({
            ...base,
            id: newId("ocr"),
            partyId: effect.partyId,
            courseId: effect.courseId,
            enrollmentId: effect.enrollmentId,
            bucket: effect.bucket,
            unitValueCents: null,
            kind: effect.kind,
            quantity: effect.kind === "revoke" ? -effect.count : effect.count,
          }),
        );
      }
    } else {
      const { participantPartyIds, parkedPartyIds, creditUses, ...log } = effect;
      statements.push(
        db.insert(fltBoatLogs).values({
          ...base,
          ...log,
          participantPartyIdsJson: JSON.stringify(participantPartyIds),
          parkedPartyIdsJson: JSON.stringify(parkedPartyIds),
        }),
        ...creditUses.map(({ partyId, bucket }) =>
          db.insert(crsOutingCredits).values({
            ...base,
            id: newId("ocr"),
            partyId,
            bucket,
            kind: "use",
            quantity: -1,
          }),
        ),
      );
    }
  }
  return statements;
}

/** A course grants each bucket once per person: enrolling again (its second half) adds none. */
function grantOutings(
  db: Db,
  { organizationId, sourceOperationId }: { organizationId: string; sourceOperationId: string },
  { id: enrollmentId, partyId, courseId }: { id: string; partyId: string; courseId: string },
  grant: { bucket: string; count: number; faceValueCents: number | null },
) {
  const granted = db
    .select({ id: crsOutingCredits.id })
    .from(crsOutingCredits)
    .where(
      and(
        eq(crsOutingCredits.organizationId, organizationId),
        eq(crsOutingCredits.partyId, partyId),
        eq(crsOutingCredits.courseId, courseId),
        eq(crsOutingCredits.bucket, grant.bucket),
        eq(crsOutingCredits.kind, "grant"),
        eq(crsOutingCredits.status, "active"),
      ),
    );
  return db.insert(crsOutingCredits).select(
    db
      .select({
        id: sql<string>`${newId("ocr")}`.as("id"),
        organizationId: dirParties.organizationId,
        partyId: dirParties.id,
        courseId: sql<string>`${courseId}`.as("course_id"),
        enrollmentId: sql<string>`${enrollmentId}`.as("enrollment_id"),
        bucket: sql<string>`${grant.bucket}`.as("bucket"),
        unitValueCents: sql<number | null>`${grant.faceValueCents}`.as("unit_value_cents"),
        kind: sql<"grant">`'grant'`.as("kind"),
        quantity: sql<number>`${grant.count}`.as("quantity"),
        sourceOperationId: sql<string>`${sourceOperationId}`.as("source_operation_id"),
        status: sql<"active">`'active'`.as("status"),
        createdAt: sql<number>`${Date.now()}`.as("created_at"),
      })
      .from(dirParties)
      .where(and(eq(dirParties.organizationId, organizationId), eq(dirParties.id, partyId), notExists(granted))),
  );
}

/** Voids every row a (now voided) operation created, and restores rows it cancelled or issued. */
export function effectVoidStatements(db: Db, organizationId: string, sourceOperationId: string) {
  return [
    ...([dirMemberships, crsEnrollments, crsOutingCredits, fltBoatLogs] as const).map((table) =>
      db
        .update(table)
        .set({ status: "voided" })
        .where(and(eq(table.organizationId, organizationId), eq(table.sourceOperationId, sourceOperationId))),
    ),
    db
      .update(crsEnrollments)
      .set({ status: "active", revokedByOperationId: null })
      .where(
        and(
          eq(crsEnrollments.organizationId, organizationId),
          eq(crsEnrollments.revokedByOperationId, sourceOperationId),
        ),
      ),
    db
      .update(dirMemberships)
      .set({ federationStatus: "to_issue", externalCardNumber: null, issuedAt: null, issuanceOperationId: null })
      .where(
        and(
          eq(dirMemberships.organizationId, organizationId),
          eq(dirMemberships.issuanceOperationId, sourceOperationId),
        ),
      ),
  ];
}
