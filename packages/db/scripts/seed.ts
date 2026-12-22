// Seeds the local (Miniflare) D1 database used by `vite dev`, `vite preview` and Playwright.
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { createDb } from "../src/d1.ts";
import { demo, seed } from "../src/seed.ts";

const web = new URL("../../../apps/web/", import.meta.url);
const proxy = await getPlatformProxy({
  configPath: fileURLToPath(new URL("wrangler.jsonc", web)),
  persist: { path: fileURLToPath(new URL(".wrangler/state/v3", web)) },
});
await seed(createDb(proxy.env.DB as Parameters<typeof createDb>[0]));
await proxy.dispose();
console.log(`Seeded ${demo.users.map((row) => row.email).join(", ")} (password: ${demo.password})`);
