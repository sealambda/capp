import { z } from "zod";

const schema = z.object({
  APP_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32),
  EMAIL_FROM: z.email(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  AUTH_REQUIRE_EMAIL_VERIFICATION: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});

/**
 * Validates the runtime environment. Call it per request / at runtime bootstrap with whatever
 * the platform provides (Workers `env` bindings, `process.env` on Node) — never at module top level.
 * A variable set to nothing counts as not set.
 */
export function parseEnv(rawEnv: Record<string, unknown>) {
  return schema.parse(Object.fromEntries(Object.entries(rawEnv).filter(([, value]) => value !== "")));
}

export type AppEnv = z.output<typeof schema>;
