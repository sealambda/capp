import { recipeTitle } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { buttonVariants } from "@capp/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { RouteError } from "~/components/bookkeeping.tsx";
import { LinkTabs, tagLabel } from "~/components/directory.tsx";
import { AccessTab, GrantsCard } from "~/components/party-access.tsx";
import { CardsTab } from "~/components/party-cards.tsx";
import { DetailsTab } from "~/components/party-details.tsx";
import { type Profile, queries, type Statement } from "~/components/party-section.tsx";
import { StatementTab } from "~/components/party-statement.tsx";
import { pageTitle } from "~/lib/page-title.ts";

// One person or company: what they owe and are owed, their details, cards and courses, and
// whether they can sign in to the dashboard.

export const Route = createFileRoute("/org/$orgSlug/directory/$partyId")({
  validateSearch: z.object({ tab: z.enum(["statement", "details", "cards", "access"]).optional() }),
  loader: async ({ context: { queryClient }, params: { orgSlug, partyId } }) => {
    const { profile, statement, history } = queries(orgSlug, partyId);
    const [person] = await Promise.all([
      queryClient.ensureQueryData(profile),
      queryClient.ensureQueryData(statement),
      queryClient.ensureQueryData(history),
    ]);
    return { name: person.displayName };
  },
  head: ({ loaderData }) => pageTitle(loaderData?.name ?? m.dir_title()),
  errorComponent: RouteError,
  component: PartyPage,
});

function PartyPage() {
  const { orgSlug, partyId } = Route.useParams();
  const { tab = "statement" } = Route.useSearch();
  const { role } = Route.useRouteContext().organization;
  const options = queries(orgSlug, partyId);
  const { data: profile } = useSuspenseQuery(options.profile);
  const { data: statement } = useSuspenseQuery(options.statement);
  // Mirrors the server policy (packages/core/src/rbac.ts); the server still enforces it.
  const officer = role === "owner" || role === "admin";
  const tabs = [
    ["statement", m.dir_profile_statement()],
    ["details", m.dir_profile_details()],
    ["cards", m.dir_profile_cards()],
    ...(officer && profile.kind === "person" ? [["access", m.dir_profile_access()] as const] : []),
  ] as const;

  return (
    <>
      <header className="grid gap-2">
        <h1 className="font-semibold text-2xl tracking-tight">{profile.displayName}</h1>
        <p className="flex flex-wrap items-center gap-1 text-muted-foreground text-sm">
          {profile.kind === "person" ? m.dir_kind_person() : m.dir_kind_organization()}
          {profile.tags.map((tag) => (
            <Badge key={tag} variant="outline">
              {tagLabel(tag)}
            </Badge>
          ))}
          {!profile.active && <Badge variant="secondary">{m.dir_archived()}</Badge>}
        </p>
      </header>

      {officer && <QuickActions orgSlug={orgSlug} partyId={partyId} profile={profile} statement={statement} />}

      <LinkTabs
        label={profile.displayName}
        value={tab}
        tabs={tabs.map(
          ([key, label]) =>
            [
              key,
              label,
              <Link
                key={key}
                to="/org/$orgSlug/directory/$partyId"
                params={{ orgSlug, partyId }}
                search={{ tab: key }}
              />,
            ] as const,
        )}
      >
        {tab === "statement" && (
          <StatementTab key={statement.party.id} orgSlug={orgSlug} statement={statement} officer={officer} />
        )}
        {tab === "details" && <DetailsTab key={profile.id} orgSlug={orgSlug} profile={profile} officer={officer} />}
        {tab === "cards" && <CardsTab key={profile.id} orgSlug={orgSlug} profile={profile} officer={officer} />}
        {tab === "access" && officer && (
          <>
            <AccessTab orgSlug={orgSlug} profile={profile} canGrantOwner={role === "owner"} />
            <GrantsCard orgSlug={orgSlug} profile={profile} />
          </>
        )}
      </LinkTabs>
    </>
  );
}

/** The forms this party most often needs, opened with them already chosen. */
function QuickActions({
  orgSlug,
  partyId,
  profile,
  statement,
}: {
  orgSlug: string;
  partyId: string;
  profile: Profile;
  statement: Statement;
}) {
  const recipes = [
    statement.summary.receivableDueCents > 0 || profile.kind === "person" ? "member_payment" : null,
    profile.tags.includes("instructor") ? "instructor_payment" : null,
    profile.tags.includes("supplier") ? "supplier_payment" : null,
    profile.tags.includes("supplier") && statement.summary.payableDueCents > 0 ? "supplier_reduction" : null,
    profile.kind === "person" ? "membership" : null,
    profile.tags.includes("customer") || profile.kind === "organization" ? "commercial_sale" : null,
  ].filter((recipe): recipe is string => recipe !== null);
  return (
    <div className="flex flex-wrap gap-2">
      {recipes.map((recipeId, index) => (
        <Link
          key={recipeId}
          to="/org/$orgSlug/bookkeeping/new/$recipeId"
          params={{ orgSlug, recipeId }}
          search={{ party: partyId }}
          className={buttonVariants({ variant: index === 0 ? "default" : "outline" })}
        >
          {recipeTitle(recipeId)}
        </Link>
      ))}
    </div>
  );
}
