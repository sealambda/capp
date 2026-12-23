import { and, eq, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../index.ts";
import { crsEnrollments, dirMemberships, fltBoatLogs } from "../schema.ts";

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
    }
  | {
      type: "boat_log";
      id: string;
      boatId: string;
      date: string;
      instructorPartyId: string;
      participantPartyIds: string[];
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
    } else {
      const { participantPartyIds, ...log } = effect;
      statements.push(
        db
          .insert(fltBoatLogs)
          .values({ ...base, ...log, participantPartyIdsJson: JSON.stringify(participantPartyIds) }),
      );
    }
  }
  return statements;
}

/** Voids every such row a (now voided) operation created. */
export function effectVoidStatements(db: Db, organizationId: string, sourceOperationId: string) {
  return ([dirMemberships, crsEnrollments, fltBoatLogs] as const).map((table) =>
    db
      .update(table)
      .set({ status: "voided" })
      .where(and(eq(table.organizationId, organizationId), eq(table.sourceOperationId, sourceOperationId))),
  );
}
