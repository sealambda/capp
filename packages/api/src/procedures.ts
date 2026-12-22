import {
  type Actor,
  createTenantStorage,
  DomainError,
  ForbiddenError,
  hashApiKey,
  type Identity,
  NotFoundError,
  ROLES,
  UnauthorizedError,
  ValidationError,
} from "@capp/core";
import { createTenantDb, findActiveApiKeyByHash, findMembership, touchApiKey } from "@capp/db";
import { ORPCError, os } from "@orpc/server";
import { z } from "zod";
import type { AppContext } from "./context.ts";

/** Maps domain errors to oRPC errors (and so to HTTP statuses); logs anything unexpected. */
export const publicProcedure = os.$context<AppContext>().use(async ({ context, next, path }) => {
  try {
    return await next();
  } catch (error) {
    if (error instanceof DomainError) {
      throw new ORPCError(error.code, { status: error.status, message: error.message });
    }
    if (!(error instanceof ORPCError)) context.logger.error("Unhandled procedure error", { path, error });
    throw error;
  }
});

/**
 * Turns request credentials into an identity. Today: the Better Auth session cookie.
 * Bearer tokens, API keys and MCP OAuth plug in here — try each and return the first match.
 */
async function resolveSession(context: AppContext) {
  const session = await context.auth.api.getSession({ headers: context.headers });
  if (!session) return null;
  const { id, name, email } = session.user;
  const identity: Identity = { userId: id, scopes: ["*"], channel: "ui" };
  return { identity, user: { id, name, email } };
}

export const authedProcedure = publicProcedure.use(async ({ context, next }) => {
  const session = await resolveSession(context);
  if (!session) throw new UnauthorizedError();
  return next({ context: session });
});

/** Every org-scoped procedure extends this input; the slug comes from the URL (`/org/$orgSlug`). */
export const orgInput = z.object({ orgSlug: z.string().min(1).max(64) });

async function resolveOrgContext(context: AppContext, identity: Identity, orgSlug: string) {
  const membership = await findMembership(context.db, identity.userId, orgSlug);
  if (!membership) throw new NotFoundError("Organization not found");
  // Better Auth stores multiple roles comma-separated; ROLES is ordered, so this picks the highest.
  const held = membership.role?.split(",") ?? [];
  const role = ROLES.find((candidate) => held.includes(candidate));
  if (!role) throw new ForbiddenError("You are not a member of this organization");

  const actor: Actor = { ...identity, organizationId: membership.organizationId, role };
  return {
    actor,
    tenantDb: createTenantDb(context.db, actor.organizationId),
    tenantStorage: createTenantStorage(context.storage, actor.organizationId),
  };
}

/**
 * Resolves `orgSlug` to an organization the caller belongs to, then hands the procedure an
 * `actor` plus database and storage handles already pinned to that organization.
 * Runs before input validation, so it parses the slug itself.
 */
export const orgProcedure = authedProcedure.use(async ({ context, next }, input) => {
  const parsed = orgInput.safeParse(input);
  if (!parsed.success) throw new ValidationError("orgSlug is required");
  return next({ context: await resolveOrgContext(context, context.identity, parsed.data.orgSlug) });
});

/**
 * Resolves either a Better Auth session cookie OR a scoped `Authorization: Bearer capp_live_...`
 * API key matching `orgSlug`. Used on private REST endpoints callable by external club websites.
 */
export const orgOrApiKeyProcedure = publicProcedure.use(async ({ context, next }, input) => {
  const parsed = orgInput.safeParse(input);
  if (!parsed.success) throw new ValidationError("orgSlug is required");
  const orgSlug = parsed.data.orgSlug;

  const authHeader = context.headers.get("authorization");
  if (authHeader?.startsWith("Bearer capp_live_")) {
    const token = authHeader.slice("Bearer ".length).trim();
    const keyHash = await hashApiKey(token);
    const key = await findActiveApiKeyByHash(context.db, keyHash, orgSlug);
    if (!key) throw new UnauthorizedError("Invalid or revoked API key");
    context.waitUntil(
      touchApiKey(context.db, key.id, Date.now()).catch((error) =>
        context.logger.error("Failed to update API key lastUsedAt", { error }),
      ),
    );
    const actor: Actor = {
      userId: `apikey:${key.id}`,
      organizationId: key.organizationId,
      role: "admin",
      scopes: key.scopes,
      channel: "api",
    };
    return next({
      context: {
        actor,
        tenantDb: createTenantDb(context.db, actor.organizationId),
        tenantStorage: createTenantStorage(context.storage, actor.organizationId),
      },
    });
  }

  const session = await resolveSession(context);
  if (!session) throw new UnauthorizedError();
  return next({ context: await resolveOrgContext(context, session.identity, orgSlug) });
});
