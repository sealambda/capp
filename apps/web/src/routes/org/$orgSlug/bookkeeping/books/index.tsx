import type { AppRouterClient } from "@capp/api";
import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { TableCell, TableHead, TableRow } from "@capp/ui/components/table";
import { cn } from "@capp/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Chips, RouteError } from "~/components/bookkeeping.tsx";
import { BooksTable, booksInput, booksOnly, cell, num, rowLink } from "~/components/books.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// Conto economico: income and expenses of the period, sub-accounts under their parent, by fiscal
// nature or month by month.

const query = (orgSlug: string, search: Parameters<typeof booksInput>[1]) =>
  orpc.bookkeeping.books.incomeStatement.queryOptions({ input: booksInput(orgSlug, search) });

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/")({
  head: () => pageTitle(m.books_income_statement()),
  loaderDeps: ({ search }) => booksOnly(search),
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    queryClient.ensureQueryData(query(orgSlug, deps)),
  errorComponent: RouteError,
  component: IncomeStatementPage,
});

type Report = Awaited<ReturnType<AppRouterClient["bookkeeping"]["books"]["incomeStatement"]>>;
type Section = Report["income"];

function IncomeStatementPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const { data: report } = useSuspenseQuery(query(orgSlug, search));
  const [monthly, setMonthly] = useState(false);
  // Past twelve months a month's name comes round again: the year tells the two columns apart.
  const format: Intl.DateTimeFormatOptions =
    report.months.length > 12 ? { month: "short", year: "2-digit" } : { month: "short" };
  const months = report.months.map((month) => formatDay(`${month}-01`, format));
  const columns: [string, boolean][] = monthly
    ? [
        [m.books_account(), false],
        ...months.map((month): [string, boolean] => [month, true]),
        [m.bk_report_total(), true],
      ]
    : [
        [m.books_account(), false],
        [m.bk_report_institutional(), true],
        [m.bk_report_commercial(), true],
        [m.bk_report_total(), true],
      ];
  const figures = (amounts: Section["total"]) =>
    monthly
      ? [...amounts.monthly, amounts.totalCents]
      : [amounts.institutionalCents, amounts.commercialCents, amounts.totalCents];
  const rows = (section: Section, title: string) => (
    <>
      <TableRow className="bg-muted/50">
        <TableHead scope="rowgroup" colSpan={columns.length}>
          {title}
        </TableHead>
      </TableRow>
      {section.lines.map((line) => (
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
          {figures(line).map((cents, index) => (
            <TableCell key={columns[index + 1]?.[0]} className={num}>
              {cell(cents)}
            </TableCell>
          ))}
        </TableRow>
      ))}
      <TableRow className="font-medium">
        <TableHead scope="row">{m.books_total_of({ section: title })}</TableHead>
        {figures(section.total).map((cents, index) => (
          <TableCell key={columns[index + 1]?.[0]} className={num}>
            {formatCents(cents)}
          </TableCell>
        ))}
      </TableRow>
    </>
  );

  return (
    <>
      <Chips
        label={m.books_columns()}
        value={monthly ? "monthly" : "nature"}
        options={[
          { value: "nature", label: m.books_by_nature() },
          { value: "monthly", label: m.books_by_month() },
        ]}
        onChange={(value) => setMonthly(value === "monthly")}
      />
      <BooksTable
        caption={m.books_period({ from: formatDay(report.from), to: formatDay(report.to) })}
        columns={columns}
        footer={
          <TableRow className="text-sm">
            <TableHead scope="row">{m.bk_report_result()}</TableHead>
            {figures(report.result).map((cents, index) => (
              <TableCell key={columns[index + 1]?.[0]} className={cn(num, cents < 0 && "text-destructive")}>
                {formatCents(cents)}
              </TableCell>
            ))}
          </TableRow>
        }
      >
        {rows(report.income, m.bk_report_income())}
        {rows(report.expense, m.bk_report_expenses())}
      </BooksTable>
    </>
  );
}
