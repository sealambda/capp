import { createFileRoute, redirect } from "@tanstack/react-router";
import { hasOffice } from "~/lib/areas.ts";

export const Route = createFileRoute("/org/$orgSlug/")({
  beforeLoad: ({ context, params }) => {
    const target = hasOffice(context.organization.role) ? "/org/$orgSlug/bookkeeping" : "/org/$orgSlug/me";
    throw redirect({ to: target, params });
  },
});
