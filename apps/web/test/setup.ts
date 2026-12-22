import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";

// Tests name seasons, prices and years by date: the day they run must not decide whether they pass.
// Only `Date` is faked; timers are real. A test that needs another day calls `vi.setSystemTime`.
vi.useFakeTimers({ now: new Date("2026-12-21T10:00:00Z"), toFake: ["Date"] });

// MIGRATIONS is read from packages/db/migrations by vitest.config.ts.
await applyD1Migrations(
  env.DB,
  (env as typeof env & { MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).MIGRATIONS,
);
