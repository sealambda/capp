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
    delete: (key) => storage.delete(prefix + key),
    list: async (keyPrefix, options) => {
      const page = await storage.list(prefix + keyPrefix, options);
      return { ...page, keys: page.keys.map((key) => key.slice(prefix.length)) };
    },
  };
}
