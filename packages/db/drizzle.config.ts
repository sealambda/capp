import { defineConfig } from "drizzle-kit";

// Only used to generate SQL migrations; wrangler applies them (`pnpm db:migrate:local`).
export default defineConfig({ dialect: "sqlite", schema: "./src/schema.ts", out: "./migrations" });
