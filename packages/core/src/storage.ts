import type { StoragePort } from "./ports.ts";

/**
 * Pins a StoragePort to `org/<organizationId>/`. Services receive only this wrapper, so they
 * cannot address another tenant's objects; keys going in and out are relative to the prefix.
 */
export function createTenantStorage(storage: StoragePort, organizationId: string): StoragePort {
  const prefix = `org/${organizationId}/`;
  return {
    put: async (key, body, options) => ({ ...(await storage.put(prefix + key, body, options)), key }),
    get: (key) => storage.get(prefix + key),
    delete: (keys) => storage.delete(Array.isArray(keys) ? keys.map((key) => prefix + key) : prefix + keys),
    list: async (keyPrefix, options) => {
      const page = await storage.list(prefix + keyPrefix, options);
      return { ...page, keys: page.keys.map((key) => key.slice(prefix.length)) };
    },
  };
}

/**
 * Stores files, then the row that names them. When the row does not make it the files go too: with
 * nothing naming them, nobody would ever find or delete them.
 */
export async function storeWithFiles<T>(
  storage: StoragePort,
  files: { key: string; bytes: ArrayBuffer; contentType: string }[],
  row: { insert: () => Promise<T>; find: () => Promise<T | null> },
): Promise<T> {
  try {
    for (const { key, bytes, contentType } of files) await storage.put(key, bytes, { contentType });
    return await row.insert();
  } catch (error) {
    // The row may have landed and only its answer got lost. If that cannot be told, the files stay.
    const landed = await row.find().catch(() => undefined);
    if (landed) return landed;
    if (landed === null && files.length > 0) {
      await storage
        .delete(files.map(({ key }) => key))
        .catch((failure) => console.error("Deleting files without a row failed", String(failure)));
    }
    throw error;
  }
}

/** Deletes every object of a tenant's storage: the files of an organization that is no more. */
export async function emptyTenantStorage(storage: StoragePort) {
  // Always the first page: what it listed is gone by the next round.
  for (;;) {
    const { keys } = await storage.list("");
    if (keys.length === 0) return;
    await storage.delete(keys);
  }
}
