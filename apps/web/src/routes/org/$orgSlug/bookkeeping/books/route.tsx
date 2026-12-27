import { booksFilter } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { buttonVariants } from "@capp/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@capp/ui/components/dropdown-menu";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import {
  Chips,
  Choice,
  MoreFilters,
  PageHeader,
  PartyPicker,
  RouteError,
  TextInput,
  thisYear,
  today,
} from "~/components/bookkeeping.tsx";
import { type BooksSearch, booksOnly } from "~/components/books.tsx";
import { LinkTabs } from "~/components/directory.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// The books, for the owner and the auditor: every view shares the filters in the URL, so a view
// can be bookmarked and switching views keeps the slice being looked at.

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books")({
  head: () => pageTitle(m.books_title()),
  validateSearch: booksFilter,
  loader: ({ context: { queryClient }, params: { orgSlug } }) =>
    queryClient.ensureQueryData(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } })),
  errorComponent: RouteError,
  component: BooksLayout,
});

/** `[path after /books, route, label, the workbook sheet it exports as]`. */
const VIEWS = [
  ["", "/org/$orgSlug/bookkeeping/books", m.books_income_statement, "Conto_Economico"],
  ["/balance-sheet", "/org/$orgSlug/bookkeeping/books/balance-sheet", m.books_balance_sheet, "Stato_Patrimoniale"],
  ["/trial-balance", "/org/$orgSlug/bookkeeping/books/trial-balance", m.books_trial_balance, "Bilancio_Verifica"],
  ["/journal", "/org/$orgSlug/bookkeeping/books/journal", m.books_journal, "Libro_Giornale"],
  ["/open-items", "/org/$orgSlug/bookkeeping/books/open-items", m.books_open_items, "Partite_Aperte"],
  ["/fiscal", "/org/$orgSlug/bookkeeping/books/fiscal", m.books_fiscal, "Rendiconto_Cassa"],
] as const;
/** Views that are of the whole books on one day: the dimension filters do not apply to them. */
const WHOLE_BOOKS = ["/balance-sheet", "/open-items", "/fiscal"];

function BooksLayout() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const base = `/org/${orgSlug}/bookkeeping/books`;
  const path = useLocation({ select: (location) => location.pathname.slice(base.length).replace(/\/$/, "") });
  const view = path.startsWith("/accounts") ? undefined : VIEWS.find(([suffix]) => suffix === path);
  // shortcut: the calendar year of the period's end, right while fiscal years start in January.
  const year = search.year ?? Number((search.to ?? today()).slice(0, 4));
  const exportUrl = (kind: "xlsx" | "beancount", sheet?: string) =>
    `/api/rest/orgs/${orgSlug}/bookkeeping/exports/${kind}?${new URLSearchParams({ year: String(year), ...(sheet ? { sheet } : {}) })}`;

  return (
    <>
      <div data-wide hidden />
      <PageHeader title={m.books_title()} description={m.books_description()}>
        <DropdownMenu>
          <DropdownMenuTrigger className={buttonVariants({ variant: "outline" })}>
            <Download aria-hidden /> {m.books_export()}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem render={<a href={exportUrl("xlsx")} download />}>
              {m.books_export_xlsx_year({ year })}
            </DropdownMenuItem>
            {view && (
              <DropdownMenuItem render={<a href={exportUrl("xlsx", view[3])} download />}>
                {m.books_export_xlsx_view({ view: view[2]() })}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem render={<a href={exportUrl("beancount")} download />}>
              {m.books_export_beancount({ year })}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>

      {/* An account's page (`/accounts/1000`) is under no tab: none is lit, and it still shows. */}
      <LinkTabs
        label={m.books_title()}
        value={path || "/"}
        tabs={VIEWS.map(
          ([suffix, to, label]) =>
            [
              suffix || "/",
              label(),
              <Link key={suffix} to={to} params={{ orgSlug }} search={booksOnly(search)} />,
            ] as const,
        )}
      >
        <FilterBar orgSlug={orgSlug} search={search} dimensions={!WHOLE_BOOKS.includes(path)} />
        <Outlet />
      </LinkTabs>
    </>
  );
}

function FilterBar({ orgSlug, search, dimensions }: { orgSlug: string; search: BooksSearch; dimensions: boolean }) {
  const navigate = useNavigate({ from: Route.fullPath });
  const { data: pickers } = useSuspenseQuery(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }));
  const set = (patch: Partial<BooksSearch>) =>
    void navigate({ search: (current) => ({ ...current, ...patch }), replace: true });
  const years = Array.from({ length: 6 }, (_, back) => thisYear() + 1 - back);
  const choose = (
    label: string,
    value: string | undefined,
    options: { value: string; label: string }[],
    key: keyof BooksSearch,
  ) => (
    <Choice
      label={label}
      value={value ?? ""}
      options={[{ value: "", label: m.dir_filter_any() }, ...options]}
      onChange={(next) => set({ [key]: next || undefined })}
    />
  );

  return (
    <section aria-label={m.books_filters()} className="grid gap-4 print:hidden sm:grid-cols-2 lg:grid-cols-4">
      <Choice
        label={m.bk_year()}
        value={String(search.year ?? "")}
        options={[
          { value: "", label: m.books_this_year() },
          ...years.map((option) => ({ value: String(option), label: String(option) })),
        ]}
        onChange={(next) => set({ year: next ? Number(next) : undefined, from: undefined, to: undefined })}
      />
      <TextInput
        label={m.books_from()}
        type="date"
        value={search.from ?? ""}
        onChange={(event) => set({ from: event.target.value || undefined })}
      />
      <TextInput
        label={m.books_to()}
        type="date"
        value={search.to ?? ""}
        onChange={(event) => set({ to: event.target.value || undefined })}
      />
      {dimensions && (
        <MoreFilters
          active={[search.fiscalNature, search.boatId, search.courseId, search.partyId].filter(Boolean).length}
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Chips
              label={m.books_nature()}
              value={search.fiscalNature ?? "all"}
              options={[
                { value: "all", label: m.dir_filter_any() },
                { value: "institutional", label: m.bk_option_institutional() },
                { value: "commercial", label: m.bk_option_commercial() },
              ]}
              onChange={(next) =>
                set({ fiscalNature: next === "institutional" || next === "commercial" ? next : undefined })
              }
            />
            {choose(
              m.books_boat(),
              search.boatId,
              pickers.boats.map((boat) => ({ value: boat.id, label: boat.name })),
              "boatId",
            )}
            {choose(
              m.books_course(),
              search.courseId,
              pickers.courses.map((course) => ({ value: course.id, label: course.name })),
              "courseId",
            )}
            <PartyPicker
              orgSlug={orgSlug}
              label={m.books_party()}
              value={search.partyId}
              onChange={(partyId) => set({ partyId })}
            />
          </div>
        </MoreFilters>
      )}
    </section>
  );
}
