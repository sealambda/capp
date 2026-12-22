import { createAgentTools, type Field, parseOrgProfile } from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { operationOutput, withSummary } from "./bookkeeping.ts";
import { createServices } from "./services.ts";

const tags = ["Agent"];

/**
 * The tool surface for AI agents (voice assistants, a future MCP server). Whatever credentials
 * the request carries, the actor is put on the `mcp_agent` channel: an agent can prepare
 * anything its user could, and post nothing — a person approves each draft in the inbox.
 */
const agent = orgProcedure.use(async ({ context, next }) => {
  const { modules } = parseOrgProfile(await context.tenantDb.organization());
  return next({
    context: {
      tools: createAgentTools({
        ...createServices({ ...context, actor: { ...context.actor, channel: "mcp_agent" } }),
        modules,
      }),
    },
  });
});

export const agentRouter = {
  listTools: agent
    .route({ method: "GET", path: "/orgs/{orgSlug}/agent/tools", tags })
    .input(orgInput)
    .output(
      z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          recipeId: z.string().nullable(),
          fields: z.custom<Record<string, Field>>().nullable(),
        }),
      ),
    )
    .handler(({ context }) => context.tools.listTools()),
  callTool: agent
    .route({ method: "POST", path: "/orgs/{orgSlug}/agent/tools/{name}", tags })
    .input(
      orgInput.extend({
        name: z.string().min(1).max(64),
        arguments: z.record(z.string(), z.unknown()).default({}),
        idempotencyKey: z.string().min(8).max(128),
      }),
    )
    .output(
      z.discriminatedUnion("status", [
        z.object({ status: z.literal("ok"), result: z.unknown() }),
        /** Nothing was recorded: ask the user which candidate they meant, then call again with its id. */
        z.object({
          status: z.literal("needs_disambiguation"),
          unresolved: z.array(z.object({ field: z.string(), query: z.string(), candidates: z.array(z.unknown()) })),
        }),
        z.object({ status: z.literal("recorded"), operation: operationOutput, warnings: z.array(z.string()) }),
      ]),
    )
    .handler(async ({ context, input }) => {
      const result = await context.tools.callTool(input);
      return result.status === "recorded" ? { ...result, operation: withSummary(result.operation) } : result;
    }),
};
