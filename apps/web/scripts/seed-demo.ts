// Seeds the realistic 3-year demo organization (`vela-demo`) in local D1 + R2.
import { fileURLToPath } from "node:url";
import { createDb } from "@capp/api/runtime";
import { DEMO_ORG, seedRealisticDemo } from "@capp/api/testing";
import type { StoragePort } from "@capp/core";
import { getPlatformProxy } from "wrangler";

function createR2Storage(bucket: R2Bucket): StoragePort {
  return {
    async put(key, body, options) {
      const object = await bucket.put(key, body, {
        ...(options?.contentType ? { httpMetadata: { contentType: options.contentType } } : {}),
        ...(options?.customMetadata ? { customMetadata: options.customMetadata } : {}),
      });
      return { key: object.key, size: object.size, etag: object.etag };
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      const contentType = object.httpMetadata?.contentType;
      return { body: object.body, size: object.size, etag: object.etag, ...(contentType ? { contentType } : {}) };
    },
    async delete(key) {
      await bucket.delete(key);
    },
    async list(prefix, options) {
      const page = await bucket.list({ prefix, ...options });
      return { keys: page.objects.map((object) => object.key), ...(page.truncated ? { cursor: page.cursor } : {}) };
    },
  };
}

const web = new URL("../", import.meta.url);
const proxy = await getPlatformProxy({
  configPath: fileURLToPath(new URL("wrangler.jsonc", web)),
  persist: { path: fileURLToPath(new URL(".wrangler/state/v3", web)) },
});

const result = await seedRealisticDemo({
  db: createDb(proxy.env.DB as Parameters<typeof createDb>[0]),
  storage: createR2Storage(proxy.env.BUCKET as R2Bucket),
});

await proxy.dispose();

if (result.skipped) {
  console.log(`Organization /org/${result.orgSlug} already seeded (skipped).`);
} else {
  console.log(`Seeded /org/${result.orgSlug} with ${result.operationCount} operations.`);
}
console.log(
  `Logins (password: ${DEMO_ORG.password}): alice@example.com (owner), sara@example.com (admin), ivo@example.com (instructor), chiara@example.com (instructor), lorenzo@example.com (member)`,
);
