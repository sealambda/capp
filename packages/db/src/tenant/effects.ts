import { and, eq, isNull, notExists, sql } from "drizzle-orm";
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
      type: "enrollment";
      id: string;
      partyId: string;
      courseId: string;
      variant?: string | null;
      priceCents?: number | null;
      includedOutings: number;
    }
  | {
      type: "boat_log";
      id: string;
      boatId: string;
      date: string;
      instructorPartyId: string;
      participantPartyIds: string[];
      includedPartyIds: string[];
      notes: string;
    };

/** The card, enrolment and boat-log rows an operation creates, written in the same batch as its journal entry. */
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
      if (effect.includedOutings > 0) statements.push(grantOutings(db, base, effect));
    } else {
      const { participantPartyIds, includedPartyIds, ...log } = effect;
      statements.push(
        db
          .insert(fltBoatLogs)
          .values({ ...base, ...log, participantPartyIdsJson: JSON.stringify(participantPartyIds) }),
        ...includedPartyIds.map((partyId) => db.insert(crsOutingCredits).values({ ...base, partyId, quantity: -1 })),
      );
    }
  }
  return statements;
}

/** A course grants its outings once per person: enrolling again (its second half) adds none. */
function grantOutings(
  db: Db,
  { organizationId, sourceOperationId }: { organizationId: string; sourceOperationId: string },
  { partyId, courseId, includedOutings }: { partyId: string; courseId: string; includedOutings: number },
) {
  const granted = db
    .select({ id: crsOutingCredits.id })
    .from(crsOutingCredits)
    .where(
      and(
        eq(crsOutingCredits.organizationId, organizationId),
        eq(crsOutingCredits.partyId, partyId),
        eq(crsOutingCredits.courseId, courseId),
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
        quantity: sql<number>`${includedOutings}`.as("quantity"),
        sourceOperationId: sql<string>`${sourceOperationId}`.as("source_operation_id"),
        status: sql<"active">`'active'`.as("status"),
        createdAt: sql<number>`${Date.now()}`.as("created_at"),
      })
      .from(dirParties)
      .where(and(eq(dirParties.organizationId, organizationId), eq(dirParties.id, partyId), notExists(granted))),
  );
}

/** Voids every such row a (now voided) operation created. */
export function effectVoidStatements(db: Db, organizationId: string, sourceOperationId: string) {
  return ([dirMemberships, crsEnrollments, crsOutingCredits, fltBoatLogs] as const).map((table) =>
    db
      .update(table)
      .set({ status: "voided" })
      .where(and(eq(table.organizationId, organizationId), eq(table.sourceOperationId, sourceOperationId))),
  );
}
