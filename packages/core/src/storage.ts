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

/** Deletes every object of a tenant's storage: the files of an organization that is no more. */
export async function emptyTenantStorage(storage: StoragePort) {
  // Always the first page: what it listed is gone by the next round.
  for (;;) {
    const { keys } = await storage.list("");
    if (keys.length === 0) return;
    await storage.delete(keys);
  }
}
