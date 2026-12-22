import { generateOpenApiSpec, openApiHandler } from "@capp/api";
import { createFileRoute } from "@tanstack/react-router";
import { createAppContext } from "~/server/context.ts";

async function handle({ request }: { request: Request }) {
  const context = createAppContext(request.headers);
  if (new URL(request.url).pathname === "/api/rest/openapi.json") {
    return Response.json(await generateOpenApiSpec(`${context.env.APP_URL}/api/rest`));
  }
  const { response } = await openApiHandler.handle(request, { prefix: "/api/rest", context });
  return response ?? new Response("Not found", { status: 404 });
}

export const Route = createFileRoute("/api/rest/$")({ server: { handlers: { ANY: handle } } });
