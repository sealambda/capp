import { OpenAPIGenerator } from "@orpc/openapi";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { BodyLimitPlugin, RPCHandler } from "@orpc/server/fetch";
import { SimpleCsrfProtectionHandlerPlugin } from "@orpc/server/plugins";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { appRouter } from "./router.ts";

// A join request brings two files of up to 5 MB each (the cap is in core), and base64 makes them a third larger.
const maxBodySize = 14 * 1024 * 1024;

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
