import { defineConfig, devices } from "@playwright/test";

const ci = Boolean(process.env.CI);

// Runs against the production build served by `vite preview` (workerd + local D1/R2), so the
// strict production CSP is exercised too. `pnpm test:e2e` builds and seeds first (turbo.json).
export default defineConfig({
  testDir: ".",
  // One worker: the specs share one local database.
  workers: 1,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: "http://localhost:3000", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm --filter @capp/web preview",
    url: "http://localhost:3000",
    reuseExistingServer: !ci,
    timeout: 60_000,
  },
});
