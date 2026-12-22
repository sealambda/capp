import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { Separator } from "@capp/ui/components/separator";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type CertFileError, triggerFileDownload } from "~/lib/files.ts";
import { orpc } from "~/lib/orpc.ts";

/** Stable idempotency key per form attempt: retries reuse the same key, so a flaky signal never double-posts. */
export function useIdempotencyKey() {
  const ref = useRef<string | null>(null);
  return {
    get() {
      if (!ref.current) ref.current = crypto.randomUUID();
      return ref.current;
    },
    rotate() {
      ref.current = crypto.randomUUID();
    },
  };
}

/** Human display name for a card code (`CLUB` → `Club`). */
export function cardDisplayName(code: string, catalog: readonly { code: string; name: string }[] | undefined): string {
  return catalog?.find((card) => card.code === code)?.name ?? code;
}

/** Names a card by its code, for screens that hold only the code; retired card types included. */
export function useCardName(orgSlug: string) {
  const { data } = useQuery(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }));
  return (code: string) => cardDisplayName(code, data?.cardTypes);
}

export function medStatusLabel(status: string): string {
  switch (status) {
    case "valid":
      return m.med_status_valid();
    case "approved":
      return m.mem_status_approved();
    case "expiring_soon":
      return m.med_status_expiring_soon();
    case "expired":
      return m.med_status_expired();
    case "pending_review":
      return m.med_status_pending_review();
    case "rejected":
      return m.med_status_rejected();
    default:
      return m.med_status_missing();
  }
}

export function medStatusBadgeVariant(status: string): "secondary" | "outline" | "destructive" {
  switch (status) {
    case "valid":
    case "approved":
      return "secondary";
    case "expiring_soon":
    case "pending_review":
      return "outline";
    default:
      return "destructive";
  }
}

export function medKindLabel(kind: string): string {
  return kind === "agonistico" ? m.med_kind_agonistico() : m.med_kind_non_agonistico();
}

export function certFileErrorMessage(error: CertFileError): string {
  return error === "too_large" ? m.validation_file_too_large() : m.validation_file_type();
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={m.copy_value({ label })}
      onClick={() => {
        void navigator.clipboard.writeText(value);
        setCopied(true);
        toast.success(m.copied());
        setTimeout(() => setCopied(false), 1800);
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span>{copied ? m.copied() : m.settings_api_key_copy()}</span>
    </Button>
  );
}

/** Unified payment summary shown right after joining, renewing, and beside unpaid cards. */
export function PaymentInstructionsPanel({
  totalCents,
  bankTransfer,
  transferReference,
  paymentMethodHint,
}: {
  totalCents: number;
  bankTransfer: { iban?: string | undefined; accountHolder?: string | undefined; bankName?: string | undefined } | null;
  transferReference: string | null;
  paymentMethodHint?: "bank_transfer" | "cash" | undefined;
}) {
  const hasIban = Boolean(bankTransfer?.iban?.trim());
  const iban = bankTransfer?.iban?.trim() ?? "";

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>
            <h2>{m.pay_panel_title()}</h2>
          </CardTitle>
          <Badge variant="secondary" className="tabular-nums">
            {m.pay_panel_total()}: {formatCents(totalCents)}
          </Badge>
        </div>
        <CardDescription>{m.pay_panel_activation_note()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {hasIban ? (
          <>
            <div className="grid gap-3">
              {(bankTransfer?.accountHolder || bankTransfer?.bankName) && (
                <div className="grid gap-0.5">
                  {bankTransfer.accountHolder && <span className="font-medium">{bankTransfer.accountHolder}</span>}
                  {bankTransfer.bankName && (
                    <span className="text-muted-foreground text-xs">{bankTransfer.bankName}</span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="grid gap-0.5">
                  <span className="text-muted-foreground text-xs">{m.portal_iban()}</span>
                  <code className="break-all font-mono text-sm">{iban}</code>
                </div>
                <CopyButton value={iban} label={m.portal_iban()} />
              </div>

              {transferReference && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="grid gap-0.5">
                    <span className="text-muted-foreground text-xs">{m.portal_reference()}</span>
                    <span className="break-words font-medium">{transferReference}</span>
                  </div>
                  <CopyButton value={transferReference} label={m.portal_reference()} />
                </div>
              )}
              <p className="text-muted-foreground text-xs">{m.pay_panel_bank_note()}</p>
            </div>
            <Separator />
            <p className="text-muted-foreground text-xs">
              {paymentMethodHint === "cash" ? m.pay_panel_cash_preferred() : m.pay_panel_cash_alt()}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">{m.pay_panel_cash_only()}</p>
        )}
      </CardContent>
    </Card>
  );
}

/** Inline viewer for GDPR Art. 9 medical certificates and signed PDFs so officers can verify without saving to disk. */
export function CertPreviewDialog({ file, onClose }: { file: File | null; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  const isImage = Boolean(file?.type.startsWith("image/"));
  const isPdf = file?.type === "application/pdf";

  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{m.mem_cert_preview_title()}</DialogTitle>
          {file && <DialogDescription>{file.name}</DialogDescription>}
        </DialogHeader>
        {file && url && (
          <div className="grid gap-3">
            {isImage ? (
              <img src={url} alt={file.name} className="max-h-[65vh] w-full rounded-md border object-contain" />
            ) : isPdf ? (
              <iframe src={url} title={file.name} className="h-[65vh] w-full rounded-md border" />
            ) : (
              <p className="text-muted-foreground text-sm">{m.mem_cert_preview_fallback()}</p>
            )}
          </div>
        )}
        <DialogFooter>
          {file && (
            <Button type="button" variant="outline" onClick={() => triggerFileDownload(file)}>
              <Download aria-hidden /> {m.med_download()}
            </Button>
          )}
          <Button type="button" onClick={onClose}>
            {m.cancel()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
