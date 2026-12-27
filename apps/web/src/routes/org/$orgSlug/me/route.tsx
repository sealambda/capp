import { m } from "@capp/i18n/messages";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { Fragment } from "react";
import { z } from "zod";
import { RouteError } from "~/components/bookkeeping.tsx";
import { personOptions, useOpenPerson } from "~/components/personal.tsx";
import { pageTitle } from "~/lib/page-title.ts";

// The personal area: a member's own, a parent's for their children, an instructor's with their
// outings. `person` in the URL says whose; without it, the login's own.

export const Route = createFileRoute("/org/$orgSlug/me")({
  validateSearch: z.object({ person: z.string().optional() }),
  beforeLoad: ({ context: { organization }, params, search }) => {
    // An old link to someone no longer shared opens one's own area, not an error.
    if (search.person && !organization.people.some(({ id }) => id === search.person)) {
      throw redirect({ to: "/org/$orgSlug/me", params, search: {} });
    }
  },
  loaderDeps: ({ search }) => ({ person: search.person }),
  loader: ({ context: { queryClient, organization }, params: { orgSlug }, deps }) =>
    queryClient.ensureQueryData(personOptions(orgSlug, deps.person ?? organization.people[0]?.id)),
  head: () => pageTitle(m.nav_personal()),
  errorComponent: RouteError,
  component: PersonalLayout,
});

function PersonalLayout() {
  // Every page starts over with the person: a half-filled form for one must not save on another.
  return (
    <Fragment key={useOpenPerson()?.id}>
      <Outlet />
    </Fragment>
  );
}
