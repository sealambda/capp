import type { AppContext } from "@capp/api";
import { createAuth } from "@capp/auth";
import { createLogger } from "@capp/config/logger";
import { getRuntime } from "./runtime.ts";

/**
 * Builds the per-request AppContext handed to every oRPC procedure. The `auth` instance in it is
 * what `authedProcedure` uses to resolve the request's credentials into an Actor.
 */
export function createAppContext(headers: Headers): AppContext {
  const runtime = getRuntime();
  const logger = createLogger({ requestId: headers.get("cf-ray") ?? crypto.randomUUID() });
  return { ...runtime, headers, logger, auth: createAuth(runtime) };
}
