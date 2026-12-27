import type { AppRouterClient } from "@capp/api";
import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { TableCell, TableHead, TableRow } from "@capp/ui/components/table";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { RouteError } from "~/components/bookkeeping.tsx";
import { BalancedBadge, BooksTable, num, rowHead, rowLink } from "~/components/books.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// Stato patrimoniale on the period's last day: always of the whole books, so only the period applies.

const query = (orgSlug: string, search: { year?: number | undefined; to?: string | undefined }) =>
  orpc.bookkeeping.books.balanceSheet.queryOptions({ input: { orgSlug, year: search.year, to: search.to } });

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/balance-sheet")({
  head: () => pageTitle(m.books_balance_sheet()),
  loaderDeps: ({ search: { year, to } }) => ({ year, to }),
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    queryClient.ensureQueryData(query(orgSlug, deps)),
  errorComponent: RouteError,
  component: BalanceSheetPage,
});

type Side = Awaited<ReturnType<AppRouterClient["bookkeeping"]["books"]["balanceSheet"]>>["assets"];

function BalanceSheetPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const { data: sheet } = useSuspenseQuery(query(orgSlug, search));
  const lines = (side: Side) =>
    side.lines.map((line) => (
      <TableRow key={line.code}>
        <TableHead scope="row" className={rowLink}>
          <Link
            to="/org/$orgSlug/bookkeeping/books/accounts/$code"
            params={{ orgSlug, code: line.code }}
            search={{ year: search.year, to: search.to }}
            className="flex min-h-10 items-center gap-2 px-2 py-1 hover:underline"
          >
            <span className="text-muted-foreground tabular-nums">{line.code}</span> {line.name}
          </Link>
        </TableHead>
        <TableCell className={num}>{formatCents(line.balanceCents)}</TableCell>
      </TableRow>
    ));
  const total = (label: string, cents: number) => (
    <TableRow>
      <TableHead scope="row">{label}</TableHead>
      <TableCell className={num}>{formatCents(cents)}</TableCell>
    </TableRow>
  );
  const result = (label: string, cents: number) => (
    <TableRow>
      <TableHead scope="row" className={rowHead}>
        {label}
      </TableHead>
      <TableCell className={num}>{formatCents(cents)}</TableCell>
    </TableRow>
  );
  const columns: [string, boolean][] = [
    [m.books_account(), false],
    [m.books_balance(), true],
  ];

  return (
    <>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        {m.books_as_of({ date: formatDay(sheet.asOf) })} <BalancedBadge balanced={sheet.isBalanced} />
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <BooksTable
          caption={m.books_assets()}
          columns={columns}
          footer={total(m.bk_report_total(), sheet.assets.totalCents)}
        >
          {lines(sheet.assets)}
        </BooksTable>
        <BooksTable
          caption={m.books_liabilities_equity()}
          columns={columns}
          footer={total(m.bk_report_total(), sheet.totalLiabilitiesAndEquityCents)}
        >
          {lines(sheet.liabilities)}
          {lines(sheet.equity)}
          {result(m.books_prior_result(), sheet.priorYearsResultCents)}
          {result(m.books_current_result(), sheet.currentResultCents)}
        </BooksTable>
      </div>
    </>
  );
}
