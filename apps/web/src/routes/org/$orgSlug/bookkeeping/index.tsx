import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { buttonVariants } from "@capp/ui/components/button";
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from "@capp/ui/components/item";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { BookOpen, ChevronRight, Download, Inbox } from "lucide-react";
import { Figure, PageHeader, RouteError, thisYear } from "~/components/bookkeeping.tsx";
import { Dock, hubQueries, Recent } from "~/components/hub.tsx";
import { hasOffice } from "~/lib/areas.ts";
import { orpc } from "~/lib/orpc.ts";

// The officers' daily hub: the forms of every day, the health of the books, and what happened last.
// Statements live in the directory, reports in the books, an instructor's outings in their home.

const OFFICER_DOCK = ["uscita_vela", "incasso_socio", "tesseramento", "spesa_generica", "iscrizione_corso_patente"];

const officerQueries = (orgSlug: string, role: string) => ({
  ...hubQueries(orgSlug, role),
  drafts: orpc.bookkeeping.listOperations.queryOptions({ input: { orgSlug, status: "draft" } }),
  overview: orpc.bookkeeping.overview.queryOptions({ input: { orgSlug } }),
});

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/")({
  beforeLoad: ({ context: { organization }, params }) => {
    if (!hasOffice(organization.role)) throw redirect({ to: "/org/$orgSlug/me", params });
  },
  loader: ({ context: { queryClient, organization }, params: { orgSlug } }) =>
    Promise.all(
      Object.values(officerQueries(orgSlug, organization.role)).map((options) =>
        queryClient.ensureQueryData(options as never),
      ),
    ),
  errorComponent: RouteError,
  component: OfficerHub,
});

/** Makes the whole card the target of its link. */
const stretched = "absolute inset-0 rounded-[inherit] focus-visible:ring-2 focus-visible:ring-ring";

function OfficerHub() {
  const { orgSlug } = Route.useParams();
  const { role } = Route.useRouteContext().organization;
  const options = officerQueries(orgSlug, role);
  const { data: catalog } = useSuspenseQuery(options.catalog);
  const { data: overview } = useSuspenseQuery(options.overview);
  const { data: drafts } = useSuspenseQuery(options.drafts);
  // Mirrors the server policy (packages/core/src/rbac.ts); the server still enforces it.
  const books = role === "owner" || role === "auditor";
  const params = { orgSlug };
  const account = (code: "1000" | "1010", label: string, cents: number) => (
    <Figure
      label={label}
      value={formatCents(cents)}
      link={
        books && (
          <Link
            to="/org/$orgSlug/bookkeeping/books/accounts/$code"
            params={{ orgSlug, code }}
            className={stretched}
            aria-label={label}
          />
        )
      }
    />
  );

  return (
    <>
      <div data-wide hidden />
      <PageHeader title={m.bk_title()} description={m.bk_description()}>
        <div className="flex flex-wrap gap-2">
          {books && (
            <Link
              to="/org/$orgSlug/bookkeeping/books"
              params={params}
              className={buttonVariants({ variant: "outline" })}
            >
              <BookOpen aria-hidden /> {m.books_title()}
            </Link>
          )}
          {books && (
            <a
              href={`/api/rest/orgs/${orgSlug}/bookkeeping/exports/xlsx?year=${thisYear()}`}
              download
              className={buttonVariants({ variant: "outline" })}
            >
              <Download aria-hidden /> {m.books_export_xlsx()}
            </a>
          )}
        </div>
      </PageHeader>

      {/* Recording is why the page is opened: it comes before the figures. */}
      <Dock orgSlug={orgSlug} catalog={catalog} defaultDock={OFFICER_DOCK} customizable />

      {/* What waits for a person is said only while something does; the four figures are money. */}
      {drafts.length > 0 && (
        <Item
          variant="outline"
          size="sm"
          {...(role !== "auditor" && { render: <Link to="/org/$orgSlug/bookkeeping/inbox" params={params} /> })}
        >
          <ItemMedia variant="icon">
            <Inbox aria-hidden />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{m.bk_inbox_waiting({ count: drafts.length })}</ItemTitle>
          </ItemContent>
          {role !== "auditor" && (
            <ItemActions>
              <ChevronRight aria-hidden className="size-4" />
            </ItemActions>
          )}
        </Item>
      )}

      <div className="grid @4xl/main:grid-cols-4 grid-cols-2 gap-4 *:data-[slot=card]:bg-linear-to-t *:data-[slot=card]:from-primary/5 *:data-[slot=card]:to-card *:data-[slot=card]:shadow-xs dark:*:data-[slot=card]:bg-card">
        {account("1000", m.bk_kpi_cash(), overview.cashCents)}
        {account("1010", m.bk_kpi_bank(), overview.bankCents)}
        <Figure
          label={m.bk_kpi_receivables()}
          value={formatCents(overview.receivablesCents)}
          link={
            <Link
              to="/org/$orgSlug/directory"
              params={params}
              search={{ balance: "receivable" }}
              className={stretched}
              aria-label={m.bk_kpi_receivables()}
            />
          }
        />
        <Figure
          label={m.bk_kpi_payables()}
          value={formatCents(overview.payablesCents)}
          link={
            <Link
              to="/org/$orgSlug/directory"
              params={params}
              search={{ balance: "payable" }}
              className={stretched}
              aria-label={m.bk_kpi_payables()}
            />
          }
        />
      </div>

      <Recent orgSlug={orgSlug} viewer={role} />
    </>
  );
}
