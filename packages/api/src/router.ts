import { ACTIVITY_IDS, JURISDICTION_IDS, parseOrgProfile, resolveModules } from "@capp/core";
import { listOrganizations, updateUserLocale } from "@capp/db";
import { locales } from "@capp/i18n";
import type { RouterClient } from "@orpc/server";
import { z } from "zod";
import { authedProcedure } from "./procedures.ts";
import { agentRouter } from "./routers/agent.ts";
import { bookkeepingRouter } from "./routers/bookkeeping.ts";
import { coursesRouter } from "./routers/courses.ts";
import { crmRouter } from "./routers/crm.ts";
import { directoryRouter } from "./routers/directory.ts";
import { fleetRouter } from "./routers/fleet.ts";
import { membershipsRouter, publicJoinRouter } from "./routers/memberships.ts";
import { portalRouter } from "./routers/portal.ts";

export const appRouter = {
  /** The signed-in user and the organizations they can switch between. */
  me: authedProcedure
    .route({ method: "GET", path: "/me", tags: ["Session"] })
    .output(
      z.object({
        user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
        organizations: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            slug: z.string(),
            role: z.string(),
            /** Who the login acts for in the personal area: the person it is, then those shared with it. */
            people: z.array(z.object({ id: z.string(), displayName: z.string(), self: z.boolean() })),
            modules: z.object({
              jurisdiction: z.enum(JURISDICTION_IDS),
              activities: z.array(z.enum(ACTIVITY_IDS)),
              capabilities: z.array(z.enum(["fleet", "courses"])),
            }),
          }),
        ),
      }),
    )
    .handler(async ({ context }) => {
      const organizations = await listOrganizations(context.db, context.identity.userId);
      return {
        user: context.user,
        organizations: organizations.map(({ metadata, ...org }) => {
          const resolved = resolveModules(parseOrgProfile({ name: org.name, metadata }).modules);
          return {
            ...org,
            modules: { ...resolved.config, capabilities: resolved.capabilities },
          };
        }),
      };
    }),
  user: {
    /** Persists the language preference; the web app sets the Paraglide cookie alongside it. */
    updateLocale: authedProcedure
      .route({ method: "PUT", path: "/me/locale", tags: ["Session"] })
      .input(z.object({ locale: z.enum(locales) }))
      .handler(async ({ context, input }) => {
        await updateUserLocale(context.db, context.identity.userId, input.locale);
      }),
  },
  directory: directoryRouter,
  crm: crmRouter,
  fleet: fleetRouter,
  courses: coursesRouter,
  bookkeeping: bookkeepingRouter,
  agent: agentRouter,
  portal: portalRouter,
  memberships: membershipsRouter,
  publicJoin: publicJoinRouter,
};

export type AppRouterClient = RouterClient<typeof appRouter>;
