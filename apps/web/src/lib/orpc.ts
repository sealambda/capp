import { type AppRouterClient, appRouter } from "@capp/api";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { SimpleCsrfProtectionLinkPlugin } from "@orpc/client/plugins";
import { createRouterClient } from "@orpc/server";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { createAppContext } from "~/server/context.ts";

/**
 * One client, two transports: during SSR it calls the router in-process (no HTTP hop, same
 * request headers); in the browser it goes through `/api/rpc`. The server branch — and with it
 * every server-only import above — is compiled out of the client bundle.
 */
const getClient = createIsomorphicFn()
  .server(
    (): AppRouterClient => createRouterClient(appRouter, { context: () => createAppContext(getRequestHeaders()) }),
  )
  .client(
    (): AppRouterClient =>
      createORPCClient(
        new RPCLink({ url: `${window.location.origin}/api/rpc`, plugins: [new SimpleCsrfProtectionLinkPlugin()] }),
      ),
  );

export const client = getClient();
export const orpc = createTanstackQueryUtils(client);
