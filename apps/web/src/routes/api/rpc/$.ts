import { rpcHandler } from "@capp/api";
import { createFileRoute } from "@tanstack/react-router";
import { createAppContext } from "~/server/context.ts";

async function handle({ request }: { request: Request }) {
  const context = createAppContext(request.headers);
  const { response } = await rpcHandler.handle(request, { prefix: "/api/rpc", context });
  return response ?? new Response("Not found", { status: 404 });
}

export const Route = createFileRoute("/api/rpc/$")({ server: { handlers: { ANY: handle } } });
