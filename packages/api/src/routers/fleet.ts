import { boatInput } from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { createServices } from "./services.ts";

const tags = ["Fleet"];
const path = "/orgs/{orgSlug}/fleet/boats";
const boatOutput = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  chartered: z.boolean(),
  tags: z.array(z.string()),
  active: z.boolean(),
});

const fleet = orgProcedure.use(({ context, next }) => next({ context: { fleet: createServices(context).fleet } }));

export const fleetRouter = {
  /** Every boat, retired ones included. */
  listBoats: fleet
    .route({ method: "GET", path, tags })
    .input(orgInput)
    .output(z.array(boatOutput))
    .handler(({ context }) => context.fleet.listBoats()),
  /** Adds a boat, or changes the one whose `id` is given. */
  saveBoat: fleet
    .route({ method: "POST", path, tags })
    .input(orgInput.extend(boatInput.shape))
    .output(boatOutput)
    .handler(({ context, input: { orgSlug: _, ...boat } }) => context.fleet.saveBoat(boat)),
};
