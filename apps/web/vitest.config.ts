import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Integration tests run inside workerd against real local D1 and R2 (Miniflare) — no mocks, no
// Cloudflare account. Bindings are declared inline (same names as wrangler.jsonc) because the
// pool cannot load the app's `main`, which imports TanStack Start's virtual server entry.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: "2026-12-19",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: ["DB"],
        r2Buckets: ["BUCKET"],
        email: { send_email: [{ name: "EMAIL" }] },
        bindings: {
          APP_URL: "http://localhost:3000",
          BETTER_AUTH_SECRET: "x".repeat(32),
          EMAIL_FROM: "noreply@example.com",
          NODE_ENV: "test",
          AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
          MIGRATIONS: await readD1Migrations("../../packages/db/migrations"),
        },
      },
    })),
  ],
  test: { include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"] },
});
