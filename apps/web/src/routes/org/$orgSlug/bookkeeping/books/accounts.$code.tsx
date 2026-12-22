import { formatCents, formatDay, summarizeOperation } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@capp/ui/components/chart";
import { Checkbox } from "@capp/ui/components/checkbox";
import { TableCell, TableRow } from "@capp/ui/components/table";
import { cn } from "@capp/ui/lib/utils";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Area, AreaChart, ReferenceLine, XAxis } from "recharts";
import { toast } from "sonner";
import { RouteError, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { BooksTable, booksInput, booksOnly, cell, num } from "~/components/books.tsx";
import { client, orpc } from "~/lib/orpc.ts";

// Scheda conto: one account's postings with the running balance. On cash and bank accounts the
// owner ticks what matches the bank statement; ticking changes nothing else in the books.

const query = (orgSlug: string, code: string, search: Parameters<typeof booksInput>[1]) =>
  orpc.bookkeeping.books.accountRegister.queryOptions({ input: { ...booksInput(orgSlug, search), code } });

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/accounts/$code")({
  loaderDeps: ({ search }) => booksOnly(search),
  loader: ({ context: { queryClient }, params: { orgSlug, code }, deps }) =>
    queryClient.ensureQueryData(query(orgSlug, code, deps)),
  errorComponent: RouteError,
  component: AccountPage,
});

function AccountPage() {
  const { orgSlug, code } = Route.useParams();
  const search = Route.useSearch();
  const { role } = Route.useRouteContext().organization;
  const refresh = useRefreshBooks();
  const { data: register } = useSuspenseQuery(query(orgSlug, code, search));
  // Mirrors the server policy (packages/core/src/rbac.ts); the server still enforces it.
  const reconciles = role === "owner" && register.account.isLiquid;
  const open = register.lines.filter((line) => line.reconciledAt === null);

  const reconcile = useMutation({
    mutationFn: (request: { postingIds: string[]; reconciled: boolean }) =>
      client.bookkeeping.books.reconcile({ orgSlug, accountCode: code, ...request }),
    onError: showError,
    onSuccess: async (result) => {
      await refresh();
      toast.success(result.reconciled ? m.books_reconciled({ count: result.count }) : m.books_unreconciled());
    },
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>
              <span className="text-muted-foreground tabular-nums">{register.account.code}</span>{" "}
              {register.account.name}
            </h2>
          </CardTitle>
          <CardDescription className="flex flex-wrap gap-x-6 gap-y-1">
            <span>
              {m.books_opening()}: <span className="tabular-nums">{formatCents(register.openingCents)}</span>
            </span>
            <span className="font-medium text-foreground">
              {m.books_closing()}: <span className="tabular-nums">{formatCents(register.closingCents)}</span>
            </span>
          </CardDescription>
        </CardHeader>
        {/* One day's balance is a dot, not a trend. */}
        {register.sparkline.length > 1 && (
          <CardContent>
            <BalanceChart points={register.sparkline} label={m.books_sparkline({ account: register.account.name })} />
          </CardContent>
        )}
      </Card>

      {reconciles && open.length > 0 && (
        <Button
          variant="outline"
          className="justify-self-start"
          disabled={reconcile.isPending}
          onClick={() => reconcile.mutate({ postingIds: open.map((line) => line.id).slice(0, 500), reconciled: true })}
        >
          {m.books_reconcile_all({ count: open.length })}
        </Button>
      )}

      <BooksTable
        columns={[
          [m.books_date(), false],
          [m.books_operation(), false],
          [m.books_debit(), true],
          [m.books_credit(), true],
          [m.books_balance(), true],
          ...(reconciles ? ([[m.books_reconciled_column(), false]] as [string, boolean][]) : []),
        ]}
      >
        {register.lines.map((line) => (
          <TableRow key={line.id}>
            <TableCell className="align-top tabular-nums">{formatDay(line.entryDate)}</TableCell>
            <TableCell className="whitespace-normal align-top">
              <Link
                to="/org/$orgSlug/bookkeeping/operations/$opId"
                params={{ orgSlug, opId: line.operationId }}
                className="hover:underline"
              >
                {summarizeOperation(line.summary)}
              </Link>
              <span className="block text-muted-foreground text-xs">
                {[line.number, line.partyName, line.externalRef].filter(Boolean).join(" · ")}
              </span>
            </TableCell>
            <TableCell className={cn(num, "align-top")}>{cell(line.debitCents)}</TableCell>
            <TableCell className={cn(num, "align-top")}>{cell(line.creditCents)}</TableCell>
            <TableCell className={cn(num, "align-top")}>{formatCents(line.balanceCents)}</TableCell>
            {reconciles && (
              <TableCell className="align-top">
                <Checkbox
                  aria-label={m.books_reconcile_line({ date: formatDay(line.entryDate) })}
                  checked={line.reconciledAt !== null}
                  disabled={reconcile.isPending}
                  onCheckedChange={(reconciled) => reconcile.mutate({ postingIds: [line.id], reconciled })}
                />
              </TableCell>
            )}
          </TableRow>
        ))}
      </BooksTable>
    </>
  );
}

/**
 * A running balance over the period: the shape of the year at a glance, each day's figure on hover.
 * Kept in this file so that the chart library loads with this page only.
 */
function BalanceChart({ points, label }: { points: { date: string; balanceCents: number }[]; label: string }) {
  return (
    <ChartContainer
      role="img"
      aria-label={label}
      config={{ balanceCents: { label: m.books_balance(), color: "var(--primary)" } }}
      className="aspect-auto h-24 w-full"
    >
      <AreaChart data={points} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
        <XAxis dataKey="date" hide />
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(date) => formatDay(String(date))}
              formatter={(value) => <span className="tabular-nums">{formatCents(Number(value))}</span>}
            />
          }
        />
        <Area
          dataKey="balanceCents"
          type="stepAfter"
          stroke="var(--color-balanceCents)"
          fill="var(--color-balanceCents)"
          fillOpacity={0.1}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}
