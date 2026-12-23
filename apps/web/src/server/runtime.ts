// The Cloudflare Workers adapter: the only module that touches platform bindings.
// Everything below `apps/web` receives the ports built here and never sees `Env`.

import { env as bindings, waitUntil } from "cloudflare:workers";
import { createDb } from "@capp/api/runtime";
import { parseEnv } from "@capp/config/env";
import type { EmailPort, StoragePort } from "@capp/core";

/** R2 → StoragePort. Keys arrive already tenant-prefixed (`createTenantStorage` in @capp/core). */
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

/**
 * Cloudflare Email Sending (`send_email` binding) → EmailPort.
 * Workers Free: recipients must be verified destination addresses on the account.
 * Workers Paid: any recipient, once the sending domain is onboarded.
 * Local dev: the binding is simulated — messages are logged, never delivered.
 */
function createCloudflareEmail(binding: SendEmail, defaultFrom: string, production: boolean): EmailPort {
  return {
    async send({ from = defaultFrom, replyTo, ...message }) {
      // The people of the demo organization live at example.com, which accepts no mail: every message
      // would bounce and cost the sending domain its reputation. Local dev still logs them.
      if (production && [message.to].flat().every((to) => to.toLowerCase().endsWith("@example.com"))) return {};
      const { messageId } = await binding.send({ from, ...message, ...(replyTo ? { replyTo } : {}) });
      return { messageId };
    },
  };
}

/** Per-request runtime: env is parsed here, never at module top level. */
export function getRuntime() {
  const env = parseEnv({ ...bindings });
  return {
    env,
    db: createDb(bindings.DB),
    storage: createR2Storage(bindings.BUCKET),
    email: createCloudflareEmail(bindings.EMAIL, env.EMAIL_FROM, env.NODE_ENV === "production"),
    waitUntil,
  };
}
