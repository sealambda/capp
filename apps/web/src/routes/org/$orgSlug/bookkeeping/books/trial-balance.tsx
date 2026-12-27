import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { TableCell, TableHead, TableRow } from "@capp/ui/components/table";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { RouteError } from "~/components/bookkeeping.tsx";
import { BalancedBadge, BooksTable, booksInput, booksOnly, cell, num, rowHead, rowLink } from "~/components/books.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// Bilancio di verifica: every account's opening, debits, credits and closing for the period.

const query = (orgSlug: string, search: Parameters<typeof booksInput>[1]) =>
  orpc.bookkeeping.books.trialBalance.queryOptions({ input: booksInput(orgSlug, search) });

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/trial-balance")({
  head: () => pageTitle(m.books_trial_balance()),
  loaderDeps: ({ search }) => booksOnly(search),
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    queryClient.ensureQueryData(query(orgSlug, deps)),
  errorComponent: RouteError,
  component: TrialBalancePage,
});

function TrialBalancePage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const { data: trial } = useSuspenseQuery(query(orgSlug, search));
  return (
    <>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        {m.books_period({ from: formatDay(trial.from), to: formatDay(trial.to) })}
        <BalancedBadge balanced={trial.balanced} />
      </p>
      <BooksTable
        columns={[
          [m.books_account(), false],
          [m.books_opening(), true],
          [m.books_debit(), true],
          [m.books_credit(), true],
          [m.books_closing(), true],
        ]}
        footer={
          <TableRow>
            <TableHead scope="row">{m.bk_report_total()}</TableHead>
            {(["openingCents", "debitCents", "creditCents", "closingCents"] as const).map((key) => (
              <TableCell key={key} className={num}>
                {formatCents(trial.totals[key])}
              </TableCell>
            ))}
          </TableRow>
        }
      >
        {trial.lines.map((line) => (
          <TableRow key={line.code}>
            <TableHead scope="row" className={rowLink}>
              <Link
                to="/org/$orgSlug/bookkeeping/books/accounts/$code"
                params={{ orgSlug, code: line.code }}
                search={booksOnly(search)}
                className="flex min-h-10 items-center gap-2 px-2 py-1 hover:underline"
              >
                <span className="text-muted-foreground tabular-nums">{line.code}</span> {line.name}
              </Link>
            </TableHead>
            <TableCell className={num}>{cell(line.openingCents)}</TableCell>
            <TableCell className={num}>{cell(line.debitCents)}</TableCell>
            <TableCell className={num}>{cell(line.creditCents)}</TableCell>
            <TableCell className={num}>{cell(line.closingCents)}</TableCell>
          </TableRow>
        ))}
        {trial.priorYearsCents !== 0 && (
          <TableRow>
            <TableHead scope="row" className={rowHead}>
              {m.books_prior_result()}
            </TableHead>
            <TableCell className={num}>{cell(trial.priorYearsCents)}</TableCell>
            <TableCell />
            <TableCell />
            <TableCell className={num}>{cell(trial.priorYearsCents)}</TableCell>
          </TableRow>
        )}
      </BooksTable>
    </>
  );
}
