import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, PageHeader, showError } from "~/components/bookkeeping.tsx";
import { PaymentInstructionsPanel } from "~/components/membership.tsx";
import { requirePerson, usePersonal } from "~/components/personal.tsx";
import { client } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/me/payments")({
  beforeLoad: requirePerson,
  component: PaymentsPage,
});

function PaymentsPage() {
  const { orgSlug, partyId, data, refresh } = usePersonal();
  const { openItems, bankTransfer, transferReference, receipts } = data;
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof client.portal.getReceipt>> | null>(null);
  const [cancelling, setCancelling] = useState<{ operationId: string; totalCents: number } | null>(null);
  const totalOpenCents = openItems.reduce((sum, item) => sum + item.openCents, 0);

  const cancel = useMutation({
    mutationFn: (operationId: string) => client.portal.cancelUnpaidRenewal({ orgSlug, partyId, operationId }),
    onError: showError,
    onSuccess: async () => {
      setCancelling(null);
      await refresh();
      toast.success(m.portal_cancelled_toast());
    },
  });

  const openReceipt = async (receiptId: string) => {
    try {
      setReceipt(await client.portal.getReceipt({ orgSlug, partyId, receiptId }));
    } catch (error) {
      showError(error);
    }
  };

  return (
    <>
      <PageHeader title={m.portal_tab_payments()} />
      {openItems.length > 0 && (
        <PaymentInstructionsPanel
          totalCents={totalOpenCents}
          bankTransfer={bankTransfer}
          transferReference={transferReference}
        />
      )}

      <section className="grid gap-3">
        <h2 className="font-medium">{m.bk_balance_due()}</h2>
        {openItems.length === 0 ? (
          <Nothing>{m.portal_payments_empty()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {(() => {
              const groups = new Map<string, typeof openItems>();
              for (const item of openItems) {
                groups.set(item.sourceOperationId, [...(groups.get(item.sourceOperationId) ?? []), item]);
              }
              return [...groups.entries()];
            })().map(([opId, group]) => {
              const canCancel = group.every((item) => item.allocatedCents === 0);
              const groupTotal = group.reduce((sum, item) => sum + item.openCents, 0);
              return (
                <li key={opId}>
                  <Item variant="outline">
                    <ItemContent>
                      {group.length === 1 && group[0] ? (
                        <>
                          <ItemTitle>{group[0].description}</ItemTitle>
                          <ItemDescription className="tabular-nums">{formatCents(group[0].openCents)}</ItemDescription>
                        </>
                      ) : (
                        <>
                          <ItemTitle>{group.map((item) => item.description).join(" + ")}</ItemTitle>
                          <ItemDescription className="tabular-nums">
                            {formatCents(groupTotal)}
                            {canCancel ? ` · ${m.portal_cancel_bundle_hint({ count: String(group.length) })}` : ""}
                          </ItemDescription>
                        </>
                      )}
                    </ItemContent>
                    <ItemActions>
                      {canCancel && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={cancel.isPending}
                          onClick={() => setCancelling({ operationId: opId, totalCents: groupTotal })}
                        >
                          {m.portal_cancel_renewal()}
                        </Button>
                      )}
                    </ItemActions>
                  </Item>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="grid gap-3">
        <h2 className="font-medium">{m.portal_receipts_title()}</h2>
        {receipts.length === 0 ? (
          <Nothing>{m.portal_receipts_empty()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {receipts.map((row) => (
              <li key={row.id}>
                <Item variant="outline">
                  <ItemContent>
                    <ItemTitle>
                      {row.formattedNumber} · {formatDay(row.issueDate)}
                    </ItemTitle>
                    <ItemDescription className="tabular-nums">{formatCents(row.totalCents)}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Badge variant={row.status === "issued" ? "secondary" : "outline"}>
                      {row.status === "issued" ? m.portal_receipt_status_issued() : m.portal_receipt_status_voided()}
                    </Badge>
                    <Button variant="outline" size="sm" onClick={() => void openReceipt(row.id)}>
                      {m.portal_receipt_view()}
                    </Button>
                  </ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Cancelling voids the pending renewal charge and cards, so confirm first. */}
      <Dialog open={cancelling !== null} onOpenChange={(open) => !open && setCancelling(null)}>
        <DialogContent>
          {cancelling && (
            <>
              <DialogHeader>
                <DialogTitle>{m.portal_cancel_title()}</DialogTitle>
                <DialogDescription>
                  {m.portal_cancel_description({ amount: formatCents(cancelling.totalCents) })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>{m.portal_cancel_keep()}</DialogClose>
                <Button
                  variant="destructive"
                  disabled={cancel.isPending}
                  onClick={() => void cancel.mutate(cancelling.operationId)}
                >
                  {m.portal_cancel_confirm()}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={receipt !== null} onOpenChange={(open) => !open && setReceipt(null)}>
        <DialogContent>
          {receipt && (
            <>
              <DialogHeader>
                <DialogTitle>{m.bk_receipt_title({ number: receipt.number })}</DialogTitle>
                <DialogDescription>
                  {receipt.issuer.legalName} · {formatDay(receipt.issueDate)}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 text-sm">
                <ul className="grid gap-1">
                  {receipt.lines.map((line, idx) => (
                    <li key={`${idx}-${line.description}`} className="flex justify-between gap-2">
                      <span>{line.description}</span>
                      <span className="font-medium tabular-nums">{formatCents(line.amountCents)}</span>
                    </li>
                  ))}
                </ul>
                <div className="flex justify-between border-t pt-2 font-semibold tabular-nums">
                  <span>{m.join_total()}</span>
                  <span>{formatCents(receipt.totalCents)}</span>
                </div>
                <p className="text-muted-foreground text-xs">{receipt.paymentLine}</p>
                {receipt.legalNotes.map((note) => (
                  <p key={note} className="text-muted-foreground text-xs">
                    {note}
                  </p>
                ))}
                <Button variant="outline" onClick={() => window.print()}>
                  <Printer aria-hidden /> {m.bk_receipt_print()}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
