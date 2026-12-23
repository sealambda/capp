import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, redirect } from "@tanstack/react-router";
import { orpc } from "~/lib/orpc.ts";

// What the pages of the personal area share: whose area is open, and what is known about them.

/** Everything about one person, for whoever acts for them. Without a person: a login linked to nobody. */
export const personOptions = (orgSlug: string, partyId: string | undefined) =>
  orpc.portal.getDashboard.queryOptions({ input: { orgSlug, ...(partyId ? { partyId } : {}) } });

/** Guard of the pages that are about a person: a login linked to nobody only has the home. */
export function requirePerson({
  context,
  params,
}: {
  context: { organization: { people: unknown[] } };
  params: { orgSlug: string };
}) {
  if (context.organization.people.length === 0) throw redirect({ to: "/org/$orgSlug/me", params });
}

const route = getRouteApi("/org/$orgSlug/me");

/** The person whose area is open: the one in the URL, else the login's own (first in `people`). */
export function useOpenPerson() {
  const { people } = route.useRouteContext().organization;
  const { person } = route.useSearch();
  return people.find(({ id }) => id === person) ?? people[0];
}

export function usePersonal() {
  const { orgSlug } = route.useParams();
  const partyId = useOpenPerson()?.id;
  const queryClient = useQueryClient();
  const options = personOptions(orgSlug, partyId);
  const { data } = useSuspenseQuery(options);
  // `requirePerson` keeps these pages from opening without one.
  if (!data.linked || !partyId) throw new Error("No person is open");
  return {
    orgSlug,
    partyId,
    data,
    refresh: () => queryClient.invalidateQueries({ queryKey: options.queryKey }),
    /** What the server has at this moment, for the page too. */
    load: async () => {
      const now = await queryClient.fetchQuery({ ...options, staleTime: 0 });
      if (!now.linked) throw new Error("No person is open");
      return now;
    },
  };
}
