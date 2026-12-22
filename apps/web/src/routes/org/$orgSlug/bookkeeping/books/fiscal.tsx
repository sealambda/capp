import type { AppRouterClient } from "@capp/api";
import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { TableCell, TableHead, TableRow } from "@capp/ui/components/table";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Chips, Nothing, RouteError, showError, thisYear } from "~/components/bookkeeping.tsx";
import { BooksTable, cell, num, rowHead } from "~/components/books.tsx";
import { client, orpc } from "~/lib/orpc.ts";

type Rendiconto = Awaited<ReturnType<AppRouterClient["bookkeeping"]["rendiconto"]>>;
type Row = Rendiconto["inflows"][number];

// The fiscal reports: the rendiconto by cash or accrual, the L. 398/1991 VAT register, boats and
// courses, and closing the year. The year comes from the books' filter bar.

const searchSchema = z.object({ mode: z.enum(["cash", "accrual"]).optional() });
type Search = { year?: number | undefined; mode?: "cash" | "accrual" | undefined };
const queries = (orgSlug: string, { year = thisYear(), mode = "cash" }: Search) => ({
  rendiconto: orpc.bookkeeping.rendiconto.queryOptions({ input: { orgSlug, year, mode } }),
  activities: orpc.bookkeeping.activityExtract.queryOptions({ input: { orgSlug, year } }),
});

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/fiscal")({
  validateSearch: searchSchema,
  loaderDeps: ({ search: { year, mode } }) => ({ year, mode }),
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    Promise.all(Object.values(queries(orgSlug, deps)).map((options) => queryClient.ensureQueryData(options as never))),
  errorComponent: RouteError,
  component: FiscalPage,
});

/** A line that is not an account of its own: money held for, or handed back to, someone. */
const special = { advances: m.bk_report_advances, refunds: m.bk_report_refunds, deposits: m.bk_report_deposits };
const rowLabel = (row: Row) =>
  row.kind === "account" || row.kind === "payables" ? row.accountName : `${special[row.kind]()} · ${row.accountName}`;

function ReportTable({ title, rows, totalCents }: { title: string; rows: Row[]; totalCents: number }) {
  return (
    <BooksTable
      caption={title}
      columns={[
        [m.bk_report_item(), false],
        [m.bk_report_institutional(), true],
        [m.bk_report_commercial(), true],
        [m.bk_report_total(), true],
      ]}
      footer={
        <TableRow>
          <TableHead scope="row" colSpan={3}>
            {m.bk_report_total()}
          </TableHead>
          <TableCell className={num}>{formatCents(totalCents)}</TableCell>
        </TableRow>
      }
    >
      {rows.map((row) => (
        <TableRow key={`${row.kind}:${row.accountCode}`}>
          <TableHead scope="row" className={rowHead}>
            {rowLabel(row)}
          </TableHead>
          <TableCell className={num}>{cell(row.institutionalCents)}</TableCell>
          <TableCell className={num}>{cell(row.commercialCents)}</TableCell>
          <TableCell className={num}>{formatCents(row.totalCents)}</TableCell>
        </TableRow>
      ))}
    </BooksTable>
  );
}

function FiscalPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const { organization } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const year = search.year ?? thisYear();
  const options = queries(orgSlug, search);
  const { data: report } = useSuspenseQuery(options.rendiconto);
  const { data: activities } = useSuspenseQuery(options.activities);
  // Only organizations under the flat-rate regime keep this register: for the others it is absent.
  const vat = useQuery({
    ...orpc.bookkeeping.registroIvaMinori.queryOptions({ input: { orgSlug, year } }),
    retry: false,
  });
  const [closing, setClosing] = useState(false);

  const close = useMutation({
    mutationFn: () => client.bookkeeping.closePeriod({ orgSlug, year }),
    onError: showError,
    onSuccess: () => {
      setClosing(false);
      toast.success(m.bk_year_closed({ year }));
    },
  });

  return (
    <>
      <Chips
        label={m.bk_report_basis()}
        value={report.mode}
        options={[
          { value: "cash", label: m.bk_report_cash() },
          { value: "accrual", label: m.bk_report_accrual() },
        ]}
        onChange={(next) =>
          void navigate({ search: (current) => ({ ...current, mode: next === "accrual" ? "accrual" : "cash" }) })
        }
      />

      <section className="grid gap-3" aria-label={m.bk_report_rendiconto()}>
        {report.inflows.length + report.outflows.length === 0 && <Nothing>{m.bk_report_empty()}</Nothing>}
        <ReportTable title={m.bk_report_inflows()} rows={report.inflows} totalCents={report.totalInflowsCents} />
        <ReportTable title={m.bk_report_outflows()} rows={report.outflows} totalCents={report.totalOutflowsCents} />
        <p className="flex items-center justify-between font-semibold text-lg">
          {m.bk_report_result()} <span className="tabular-nums">{formatCents(report.netCents)}</span>
        </p>
        {report.tieOut && (
          <p className={report.tieOut.ok ? "text-muted-foreground text-sm" : "text-destructive text-sm"} role="status">
            {report.tieOut.ok
              ? m.bk_report_tie_out_ok({
                  opening: formatCents(report.tieOut.openingLiquidCents),
                  closing: formatCents(report.tieOut.closingLiquidCents),
                })
              : m.bk_report_tie_out_bad()}
          </p>
        )}
        {/* A year is closed once it is over: the server refuses it earlier, and nothing reopens it. */}
        {organization.role === "owner" && year < thisYear() && (
          <Button variant="ghost" className="justify-self-start" onClick={() => setClosing(true)}>
            <Lock aria-hidden /> {m.bk_close_year({ year })}
          </Button>
        )}
      </section>

      {vat.data && (
        <section className="grid gap-3">
          <BooksTable
            caption={m.bk_report_vat()}
            columns={[
              [m.bk_report_vat_period(), false],
              [m.bk_report_vat_taxable(), true],
              [m.bk_report_vat_collected(), true],
              [m.bk_report_vat_due(), true],
            ]}
          >
            {vat.data.quarters.map((quarter) => (
              <TableRow key={quarter.label}>
                <TableHead scope="row" className={rowHead}>
                  {quarter.label}
                </TableHead>
                <TableCell className={num}>{formatCents(quarter.imponibileCents)}</TableCell>
                <TableCell className={num}>{formatCents(quarter.ivaIncassataCents)}</TableCell>
                <TableCell className={num}>{formatCents(quarter.ivaDovutaForfaitCents)}</TableCell>
              </TableRow>
            ))}
          </BooksTable>
          {vat.data.ceilingCents !== null && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {m.bk_report_vat_ceiling({
                amount: formatCents(vat.data.ytdCommercialTotalCents),
                ceiling: formatCents(vat.data.ceilingCents),
              })}
              {vat.data.ceilingExceeded && <Badge variant="destructive">{m.bk_instructor_cap_exceeded()}</Badge>}
            </p>
          )}
          <p className="text-muted-foreground text-sm">
            {m.bk_report_vat_ires({ amount: formatCents(vat.data.iresForfaitBaseCents) })}
          </p>
        </section>
      )}

      {activities.boats.length + activities.courses.length > 0 && (
        <BooksTable
          caption={m.bk_report_activities()}
          columns={[
            [m.bk_report_item(), false],
            [m.bk_report_income(), true],
            [m.bk_report_expenses(), true],
            [m.bk_report_result(), true],
          ]}
        >
          {[...activities.boats, ...activities.courses].map((activity) => (
            <TableRow key={activity.id}>
              <TableHead scope="row" className={rowHead}>
                {activity.name}
              </TableHead>
              <TableCell className={num}>{formatCents(activity.incomeCents)}</TableCell>
              <TableCell className={num}>{formatCents(activity.expenseCents)}</TableCell>
              <TableCell className={num}>{formatCents(activity.netCents)}</TableCell>
            </TableRow>
          ))}
        </BooksTable>
      )}

      <Dialog open={closing} onOpenChange={setClosing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_close_year_title({ year })}</DialogTitle>
            <DialogDescription>{m.bk_close_year_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClosing(false)}>
              {m.cancel()}
            </Button>
            <Button variant="destructive" disabled={close.isPending} onClick={() => close.mutate()}>
              {m.bk_close_year({ year })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
