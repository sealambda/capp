import { createFileRoute, notFound, Outlet, useMatchRoute } from "@tanstack/react-router";
import { AppShell } from "~/components/app-shell.tsx";
import { PersonalShell } from "~/components/personal-shell.tsx";
import { hasOffice } from "~/lib/areas.ts";
import { requireMe } from "~/lib/session.ts";

// The tenant comes from the URL, so two tabs can show two organizations at once. This guard is
// navigation UX only — every procedure re-checks membership on the server (`orgProcedure`).
export const Route = createFileRoute("/org/$orgSlug")({
  beforeLoad: async ({ context, params, location }) => {
    const me = await requireMe(context.queryClient, location.href);
    const organization = me.organizations.find((candidate) => candidate.slug === params.orgSlug);
    if (!organization) throw notFound();
    return { me, organization };
  },
  component: OrgLayout,
});

function OrgLayout() {
  const { me, organization } = Route.useRouteContext();
  const matchRoute = useMatchRoute();
  // Who has no office stays in the personal frame on every page: an instructor's outing form too.
  const personal =
    !hasOffice(organization.role) ||
    matchRoute({ to: "/org/$orgSlug/me", params: { orgSlug: organization.slug }, fuzzy: true });
  const Shell = personal ? PersonalShell : AppShell;
  return (
    <Shell user={me.user} organizations={me.organizations} current={organization}>
      <Outlet />
    </Shell>
  );
}
