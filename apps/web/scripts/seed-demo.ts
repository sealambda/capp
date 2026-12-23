// Seeds the realistic 3-year demo organization (`vela-demo`) in local D1 + R2, or in production's
// with `--remote`, where every demo login gets the password in DEMO_PASSWORD.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "@capp/api/runtime";
import { DEMO_ORG, seedRealisticDemo } from "@capp/api/testing";
import { getPlatformProxy, unstable_readConfig } from "wrangler";
import { createR2Storage } from "../src/server/storage.ts";

const web = new URL("../", import.meta.url);
let configPath = fileURLToPath(new URL("wrangler.jsonc", web));
const remote = process.argv.includes("--remote");
const password = remote ? process.env.DEMO_PASSWORD : DEMO_ORG.password;
if (!password || (remote && (password.length < 12 || password === DEMO_ORG.password))) {
  throw new Error("--remote needs a private DEMO_PASSWORD of at least 12 characters");
}
if (remote) {
  // A config of its own: `remote: true` in wrangler.jsonc would point `pnpm dev` at production.
  const { name, compatibility_date, d1_databases, r2_buckets } = unstable_readConfig({ config: configPath });
  mkdirSync(new URL(".wrangler/", web), { recursive: true });
  configPath = fileURLToPath(new URL(".wrangler/seed-remote.json", web));
  writeFileSync(
    configPath,
    JSON.stringify({
      name,
      compatibility_date,
      d1_databases: d1_databases.map((binding) => ({ ...binding, remote: true })),
      r2_buckets: r2_buckets.map((binding) => ({ ...binding, remote: true })),
    }),
  );
}
const proxy = await getPlatformProxy({
  configPath,
  persist: { path: fileURLToPath(new URL(".wrangler/state/v3", web)) },
});

const result = await seedRealisticDemo({
  db: createDb(proxy.env.DB as Parameters<typeof createDb>[0]),
  storage: createR2Storage(proxy.env.BUCKET as R2Bucket),
  password,
});

await proxy.dispose();

if (result.skipped) {
  console.log(`Organization /org/${result.orgSlug} already seeded (skipped).`);
} else {
  console.log(`Seeded /org/${result.orgSlug} with ${result.operationCount} operations.`);
}
console.log(
  `Logins (password: ${remote ? "DEMO_PASSWORD" : DEMO_ORG.password}): alice@example.com (owner), sara@example.com (admin), ivo@example.com (instructor), chiara@example.com (instructor), lorenzo@example.com (member)`,
);
