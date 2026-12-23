/**
 * Runtime ports. `packages/core`, `api`, `auth` and `db` only ever see these interfaces; the
 * platform adapters (Cloudflare today) live in `apps/web/src/server/runtime.ts`.
 */

export interface EmailPort {
  send(input: {
    to: string | string[];
    /** Defaults to the configured `EMAIL_FROM` sender. */
    from?: string;
    subject: string;
    html: string;
    text: string;
    replyTo?: string;
  }): Promise<{ messageId?: string }>;
}

export interface StoragePort {
  put(
    key: string,
    body: ArrayBuffer | ReadableStream | string,
    options?: { contentType?: string; customMetadata?: Record<string, string> },
  ): Promise<{ key: string; size: number; etag: string }>;
  get(key: string): Promise<{ body: ReadableStream; contentType?: string; size: number; etag: string } | null>;
  /** At most 1000 keys at once, which is also the largest page `list` returns. */
  delete(keys: string | string[]): Promise<void>;
  list(prefix: string, options?: { limit?: number; cursor?: string }): Promise<{ keys: string[]; cursor?: string }>;
}

/** Keeps the runtime alive until the promise settles (Cloudflare `ctx.waitUntil`). */
export type WaitUntilFn = (promise: Promise<unknown>) => void;
