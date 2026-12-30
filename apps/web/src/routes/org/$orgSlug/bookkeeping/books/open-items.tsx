import type { AppRouterClient } from "@capp/api";
import { AGING_BUCKETS } from "@capp/api/schemas";
import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { TableCell, TableHead, TableRow } from "@capp/ui/components/table";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { RouteError, showError, today } from "~/components/bookkeeping.tsx";
import { BooksTable, num, rowHead } from "~/components/books.tsx";
import { byText, columnsOf, DataTable } from "~/components/data-table.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// Partite aperte as they stood on the period's last day (today by default), by how late they are
// (as of today, while that day is yet to come).

const query = (orgSlug: string, asOf: string) =>
  orpc.bookkeeping.books.openItems.queryOptions({ input: { orgSlug, asOf } });
const asOfOf = (search: { year?: number | undefined; to?: string | undefined }) =>
  search.to ?? (search.year ? `${search.year}-12-31` : today());

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/open-items")({
  head: () => pageTitle(m.books_open_items()),
  loaderDeps: ({ search }) => ({ asOf: asOfOf(search) }),
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    queryClient.ensureQueryData(query(orgSlug, deps.asOf)),
  errorComponent: RouteError,
  component: OpenItemsPage,
});

const BUCKET_LABELS: Record<(typeof AGING_BUCKETS)[number], () => string> = {
  not_due: m.books_aging_not_due,
  days_0_30: m.books_aging_30,
  days_31_60: m.books_aging_60,
  days_61_90: m.books_aging_90,
  days_over_90: m.books_aging_over,
};

type Report = Awaited<ReturnType<AppRouterClient["bookkeeping"]["books"]["openItems"]>>;
const item = columnsOf<Report["items"][number]>();
const deposit = columnsOf<Report["deposits"][number]>();

function PendingInvoicesCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const { data: pending = [] } = useQuery(orpc.bookkeeping.pendingInvoices.queryOptions({ input: { orgSlug } }));
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (params: { openItemId: string; invoiceNumber: string }) =>
      client.bookkeeping.recordInvoiceNumber({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.bookkeeping.key() });
      toast.success(m.bk_invoice_saved());
    },
  });
  if (pending.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.bk_invoices_todo()}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        {pending.map((row) => (
          <Item key={row.id} variant="outline">
            <ItemContent>
              <ItemTitle>
                {row.partyName} · {formatCents(row.originalAmountCents)}
              </ItemTitle>
              <ItemDescription>
                {row.description} · {formatDay(row.itemDate)}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="flex flex-wrap items-center gap-2">
              <Input
                placeholder={m.bk_invoice_number_placeholder()}
                value={numbers[row.id] ?? ""}
                onChange={(e) => setNumbers((cur) => ({ ...cur, [row.id]: e.target.value }))}
                className="w-36"
              />
              <Button
                size="sm"
                disabled={!(numbers[row.id] ?? "").trim() || save.isPending}
                onClick={() => void save.mutate({ openItemId: row.id, invoiceNumber: (numbers[row.id] ?? "").trim() })}
              >
                {m.bk_invoice_save()}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </CardContent>
    </Card>
  );
}

function OpenItemsPage() {
  const { orgSlug } = Route.useParams();
  const asOf = asOfOf(Route.useSearch());
  const { data: report } = useSuspenseQuery(query(orgSlug, asOf));
  const [items, deposits] = useMemo(() => {
    const party = (partyId: string, name: string) => (
      <Link
        to="/org/$orgSlug/directory/$partyId"
        params={{ orgSlug, partyId }}
        className="flex min-h-10 items-center px-2 py-1 hover:underline"
      >
        {name}
      </Link>
    );
    return [
      item.columns([
        item.accessor("partyName", {
          header: () => m.books_party(),
          sortFn: byText,
          cell: ({ row }) => party(row.original.partyId, row.original.partyName),
        }),
        item.display({
          id: "item",
          header: () => m.books_item(),
          cell: ({ row: { original } }) => (
            <div className="min-w-40">
              {original.description}
              <span className="block text-muted-foreground text-xs">
                {original.direction === "receivable" ? m.dir_col_owes_us() : m.dir_col_we_owe()} ·{" "}
                {original.controlAccountCode} · {formatDay(original.itemDate)}
              </span>
            </div>
          ),
        }),
        // ISO dates: their text order is their date order.
        item.accessor((row) => row.dueDate ?? row.itemDate, {
          id: "due",
          header: () => m.books_due(),
          sortFn: byText,
          cell: (context) => <span className="whitespace-nowrap">{formatDay(context.getValue())}</span>,
        }),
        item.accessor("openCents", {
          header: () => m.books_open(),
          meta: { numeric: true },
          cell: (context) => formatCents(context.getValue()),
        }),
        item.accessor("daysPastDue", {
          header: () => m.books_days_late(),
          meta: { numeric: true },
          cell: (context) => context.getValue() || "",
        }),
      ]),
      deposit.columns([
        deposit.accessor("partyName", {
          header: () => m.books_party(),
          sortFn: byText,
          cell: ({ row }) => party(row.original.partyId, row.original.partyName),
        }),
        deposit.accessor("heldCents", {
          header: () => m.books_open(),
          meta: { numeric: true },
          cell: (context) => formatCents(context.getValue()),
        }),
      ]),
    ];
  }, [orgSlug]);

  return (
    <>
      <p className="text-sm">{m.books_as_of({ date: formatDay(report.asOf) })}</p>
      <BooksTable
        columns={[
          [m.books_aging(), false],
          ...AGING_BUCKETS.map((bucket): [string, boolean] => [BUCKET_LABELS[bucket](), true]),
        ]}
      >
        {(["receivable", "payable"] as const).map((direction) => (
          <TableRow key={direction}>
            <TableHead scope="row" className={rowHead}>
              {direction === "receivable" ? m.dir_col_owes_us() : m.dir_col_we_owe()}
            </TableHead>
            {AGING_BUCKETS.map((bucket) => (
              <TableCell key={bucket} className={num}>
                {formatCents(report[direction][bucket])}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </BooksTable>

      <DataTable caption={m.books_open_items()} columns={items} data={report.items} rowId={(row) => row.id} />

      <PendingInvoicesCard orgSlug={orgSlug} />

      {report.deposits.length > 0 && (
        <DataTable caption={m.dir_deposits()} columns={deposits} data={report.deposits} rowId={(row) => row.partyId} />
      )}
    </>
  );
}
