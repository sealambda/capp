import { z } from "zod";
import type { ActivityRef, FleetPort } from "./bookkeeping/ports.ts";
import { ConflictError, NotFoundError } from "./errors.ts";
import { type Actor, authorize } from "./rbac.ts";

interface Boat extends ActivityRef {
  /** Not the school's own: it pays the owner to use it. */
  chartered: boolean;
  /** Free labels. Nothing is decided by them: what an outing was is said on the outing. */
  tags: string[];
  active: boolean;
}

export interface FleetRepo extends FleetPort {
  listBoats(): Promise<Boat[]>;
  /** Adds one, or changes the one with `id` (`null`: no such id). */
  saveBoat(values: Omit<Boat, "id"> & { id?: string | undefined }): Promise<Boat | null>;
}

const tag = z.string().trim().toLowerCase().min(1).max(40);

export const boatInput = z.object({
  id: z.string().optional(),
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(80),
  chartered: z.boolean().default(false),
  tags: z
    .array(tag)
    .max(12)
    .default([])
    .transform((tags) => [...new Set(tags)]),
  active: z.boolean().default(true),
});

/** The boats: which ones the school has, which of them it charters, and which are retired. */
export function createFleetService({ actor, fleet }: { actor: Actor; fleet: FleetRepo }) {
  const organization = { organizationId: actor.organizationId };
  return {
    /** Every boat, retired ones included. */
    async listBoats() {
      authorize(actor, "fleet:read", organization);
      return fleet.listBoats();
    },

    async saveBoat(input: z.output<typeof boatInput>) {
      authorize(actor, "fleet:manage", organization);
      const boats = await fleet.listBoats();
      if (boats.some((boat) => boat.code === input.code && boat.id !== input.id)) {
        throw new ConflictError("Another boat has that code");
      }
      const saved = await fleet.saveBoat(input);
      if (!saved) throw new NotFoundError("Boat not found");
      return saved;
    },
  };
}
