import { recipeHint, recipeTitle } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PageHeader, RouteError } from "~/components/bookkeeping.tsx";
import { ManualJournalForm } from "~/components/manual-journal-form.tsx";
import { RecordForm } from "~/components/recipe-form.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";
import { defaults } from "~/lib/recipe-input.ts";

// One form for every recipe: it is built from the same field metadata the server validates with,
// so a recipe added in `@capp/core` gets its form without a line of UI.

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/new/$recipeId")({
  /** `draft`: reopen a draft in its form. `party`, `course`: start with these already chosen. */
  validateSearch: z.object({
    draft: z.string().optional(),
    party: z.string().optional(),
    course: z.string().optional(),
  }),
  loaderDeps: ({ search }) => ({ draft: search.draft }),
  loader: async ({ context: { queryClient }, params: { orgSlug }, deps }) => {
    await Promise.all([
      queryClient.ensureQueryData(orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } })),
      queryClient.ensureQueryData(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } })),
      queryClient.ensureQueryData(orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } })),
      deps.draft &&
        queryClient.ensureQueryData(orpc.bookkeeping.getOperation.queryOptions({ input: { orgSlug, id: deps.draft } })),
    ]);
  },
  head: ({ params }) => pageTitle(recipeTitle(params.recipeId)),
  errorComponent: RouteError,
  component: RecordPage,
});

function RecordPage() {
  const { orgSlug, recipeId } = Route.useParams();
  const search = Route.useSearch();
  const { organization } = Route.useRouteContext();
  const { data: catalog } = useSuspenseQuery(orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } }));
  const { data: pickers } = useSuspenseQuery(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }));
  const { data: prices } = useSuspenseQuery(orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } }));
  const draft = useQuery({
    ...orpc.bookkeeping.getOperation.queryOptions({ input: { orgSlug, id: search.draft ?? "" } }),
    enabled: Boolean(search.draft),
  });
  const recipe = catalog.recipes.find((candidate) => candidate.recipeId === recipeId && candidate.access !== "none");

  if (!recipe) {
    return <PageHeader title={recipeTitle(recipeId)} description={m.bk_unknown_recipe()} />;
  }
  if (search.draft && !draft.data) return <PageHeader title={recipeTitle(recipeId)} />;

  if (recipeId === "manual_entry") {
    return (
      <>
        <PageHeader title={recipeTitle(recipeId)} description={recipeHint(recipeId)} />
        <ManualJournalForm
          key={search.draft ?? recipeId}
          orgSlug={orgSlug}
          pickers={pickers}
          access={recipe.access === "draft" ? "draft" : "post"}
          initial={draft.data?.input}
          draftId={search.draft}
        />
      </>
    );
  }

  // Who the form starts with: the instructor logging their own outing, or the person whose
  // statement the form was opened from.
  const initial = defaults(recipe.fields);
  if ("seasonYear" in recipe.fields) initial.seasonYear = pickers.defaultSeasonYear;
  for (const [name, field] of Object.entries(recipe.fields)) {
    if (field.type === "party" && field.tag && pickers.self?.tags.includes(field.tag)) initial[name] = pickers.self.id;
  }
  const first = Object.entries(recipe.fields).find(([, field]) => field.type === "party");
  if (search.party && first) initial[first[0]] = search.party;
  if (search.course && "course" in recipe.fields) initial.course = search.course;

  return (
    <>
      <PageHeader title={recipeTitle(recipeId)} description={recipeHint(recipeId)} />
      <RecordForm
        key={search.draft ?? recipeId}
        recipe={recipe}
        initial={{ ...initial, ...draft.data?.input }}
        draftId={search.draft}
        shared={{
          orgSlug,
          catalog,
          pickers,
          prices,
          officer: organization.role === "owner" || organization.role === "admin",
          hasAmount: "amountCents" in recipe.fields,
        }}
      />
    </>
  );
}
