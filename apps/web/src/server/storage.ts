import type { StoragePort } from "@capp/core";

/** R2 → StoragePort. Keys arrive already tenant-prefixed (`createTenantStorage` in @capp/core). */
export function createR2Storage(bucket: R2Bucket): StoragePort {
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
