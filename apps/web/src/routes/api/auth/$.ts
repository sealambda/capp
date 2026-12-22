import { createFileRoute } from "@tanstack/react-router";
import { createAppContext } from "~/server/context.ts";

// Better Auth owns everything under /api/auth (sessions, organizations, invitations).
const handle = ({ request }: { request: Request }) => createAppContext(request.headers).auth.handler(request);

export const Route = createFileRoute("/api/auth/$")({ server: { handlers: { GET: handle, POST: handle } } });
