import { z } from "zod";
import { NotFoundError } from "./errors.ts";
import type { ApiKeyRow } from "./membership/types.ts";
import { type Actor, authorize } from "./rbac.ts";

export const API_KEY_SCOPES = [
  "membership:request:create",
  "bk:prices:read",
  "directory:import",
  // Opening balances: all a key can record is a draft, which the owner approves.
  "bk:treasury_ops:draft",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const apiKeyCreateInput = z.object({
  name: z.string().trim().min(2).max(80),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length),
});

export interface ApiKeyRepo {
  list(): Promise<ApiKeyRow[]>;
  insert(row: Omit<ApiKeyRow, "createdAt" | "lastUsedAt" | "revokedAt">): Promise<ApiKeyRow>;
  revoke(id: string, revokedAt: number): Promise<boolean>;
}

/** SHA-256 hex digest of a plaintext API key (never store raw tokens). */
export async function hashApiKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Generates a random `capp_live_...` API key, returning plaintext once alongside its prefix and hash. */
async function generateApiKey() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const token = `capp_live_${hex}`;
  const keyPrefix = token.slice(0, 18);
  const keyHash = await hashApiKey(token);
  return { token, keyPrefix, keyHash };
}

export function createApiKeyService(deps: {
  actor: Actor;
  repo: ApiKeyRepo;
  newId: (prefix: string) => string;
  now?: () => number;
}) {
  const { actor, repo, newId } = deps;
  const now = deps.now ?? Date.now;
  const organization = { organizationId: actor.organizationId };

  return {
    async list() {
      authorize(actor, "api_key:manage", organization);
      const rows = await repo.list();
      return rows.map(({ keyHash: _, ...rest }) => rest);
    },

    async create(input: z.output<typeof apiKeyCreateInput>) {
      authorize(actor, "api_key:manage", organization);
      const { token, keyPrefix, keyHash } = await generateApiKey();
      const row = await repo.insert({
        id: newId("key"),
        organizationId: actor.organizationId,
        name: input.name,
        keyPrefix,
        keyHash,
        scopes: [...new Set(input.scopes)],
        createdByUserId: actor.userId,
      });
      const { keyHash: _, ...meta } = row;
      return { apiKey: meta, token };
    },

    async revoke(id: string) {
      authorize(actor, "api_key:manage", organization);
      if (!(await repo.revoke(id, now()))) throw new NotFoundError("API key not found");
    },
  };
}
