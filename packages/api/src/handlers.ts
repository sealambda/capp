import { OpenAPIGenerator } from "@orpc/openapi";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { BodyLimitPlugin, RPCHandler } from "@orpc/server/fetch";
import { SimpleCsrfProtectionHandlerPlugin } from "@orpc/server/plugins";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { appRouter } from "./router.ts";

// Allow up to 10 MB JSON bodies for base64-encoded medical certificates and signed PDF uploads (5 MB binary cap per file in core).
const maxBodySize = 10 * 1024 * 1024;

/** Type-safe RPC transport (`/api/rpc`), used by the web app. Requires the oRPC CSRF header. */
export const rpcHandler = new RPCHandler(appRouter, {
  plugins: [new BodyLimitPlugin({ maxBodySize }), new SimpleCsrfProtectionHandlerPlugin()],
});

/** REST transport (`/api/rest`) generated from the same router, for third parties and mobile. */
export const openApiHandler = new OpenAPIHandler(appRouter, {
  plugins: [new BodyLimitPlugin({ maxBodySize })],
});

export function generateOpenApiSpec(serverUrl: string) {
  return new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] }).generate(appRouter, {
    info: { title: "capp API", version: "0.0.0" },
    servers: [{ url: serverUrl }],
  });
}
