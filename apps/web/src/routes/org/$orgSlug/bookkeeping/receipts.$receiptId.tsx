import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Alert, AlertTitle } from "@capp/ui/components/alert";
import { Button } from "@capp/ui/components/button";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableRow } from "@capp/ui/components/table";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { PageHeader, RouteError } from "~/components/bookkeeping.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

const receiptOptions = (orgSlug: string, receiptId: string) =>
  orpc.bookkeeping.getReceipt.queryOptions({ input: { orgSlug, receiptId } });

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/receipts/$receiptId")({
  loader: ({ context: { queryClient }, params: { orgSlug, receiptId } }) =>
    queryClient.ensureQueryData(receiptOptions(orgSlug, receiptId)),
  head: ({ loaderData }) => pageTitle(loaderData ? m.bk_receipt_title({ number: loaderData.number }) : m.bk_title()),
  errorComponent: RouteError,
  component: ReceiptPage,
});

// The receipt is a legal document issued in Italian: the sheet is always in Italian, whatever
// language the app is shown in. Printing hides everything but the sheet (`print:hidden`).
const it = { locale: "it" } as const;
const euros = (cents: number) => formatCents(cents, "it");

function PersonBlock({ title, person }: { title: string; person: { name: string; taxCode: string | null } }) {
  return (
    <div>
      <h2 className="text-muted-foreground text-xs uppercase tracking-wide">{title}</h2>
      <p className="font-medium">{person.name}</p>
      {person.taxCode && <p className="text-sm">{m.bk_receipt_tax_code({ code: person.taxCode }, it)}</p>}
    </div>
  );
}

function ReceiptPage() {
  const { orgSlug, receiptId } = Route.useParams();
  const { data: receipt } = useSuspenseQuery(receiptOptions(orgSlug, receiptId));
  const { issuer } = receipt;

  return (
    <>
      <PageHeader title={m.bk_receipt_title({ number: receipt.number })}>
        <Button onClick={() => window.print()}>
          <Printer aria-hidden /> {m.bk_receipt_print()}
        </Button>
      </PageHeader>

      <article className="grid gap-6 rounded-xl border bg-card p-6 print:border-0 print:p-0" lang="it">
        <header className="grid gap-1">
          <p className="font-semibold text-lg">{issuer.legalName}</p>
          {issuer.legalAddress && <p className="text-sm">{issuer.legalAddress}</p>}
          {issuer.taxCode && <p className="text-sm">{m.bk_receipt_tax_code({ code: issuer.taxCode }, it)}</p>}
          {issuer.vatNumber && <p className="text-sm">{m.bk_receipt_vat_number({ code: issuer.vatNumber }, it)}</p>}
        </header>

        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-semibold text-xl">{m.bk_receipt_title({ number: receipt.number }, it)}</p>
          <p>{m.bk_receipt_date({ date: formatDay(receipt.issueDate, { dateStyle: "long" }, "it") }, it)}</p>
        </div>
        {receipt.status === "voided" && (
          <Alert variant="destructive">
            <AlertTitle className="uppercase">
              {m.bk_receipt_voided({}, it)}
              {receipt.voidReason && ` — ${receipt.voidReason}`}
            </AlertTitle>
          </Alert>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <PersonBlock title={m.bk_receipt_beneficiary({}, it)} person={receipt.beneficiary} />
          {receipt.payer && <PersonBlock title={m.bk_receipt_payer({}, it)} person={receipt.payer} />}
        </div>

        {/* A sheet that is printed: the type of a document, not of the compact app. */}
        <Table className="text-base">
          <TableBody>
            {receipt.lines.map((line) => (
              <TableRow key={line.description}>
                <TableCell className="whitespace-normal ps-0">{line.description}</TableCell>
                <TableCell className="pe-0 text-end tabular-nums">{euros(line.amountCents)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter className="bg-transparent font-semibold">
            <TableRow>
              <TableHead scope="row" className="ps-0 font-semibold">
                {m.bk_report_total({}, it)}
              </TableHead>
              <TableCell className="pe-0 text-end tabular-nums">{euros(receipt.totalCents)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>

        <footer className="grid gap-1 text-sm">
          <p>{m.bk_receipt_sport({ sport: receipt.sport }, it)}</p>
          <p>{receipt.paymentLine}</p>
          {receipt.legalNotes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </footer>
      </article>
    </>
  );
}
