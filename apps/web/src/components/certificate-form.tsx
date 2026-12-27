import { computeCertificateExpiry } from "@capp/core";
import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { NativeSelectOption } from "@capp/ui/components/native-select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { showError, today } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { medKindLabel, medStatusBadgeVariant, medStatusLabel } from "~/components/membership.tsx";
import { Line, lines } from "~/components/party-section.tsx";
import { client, orpc } from "~/lib/orpc.ts";

const kind = z.enum(["non_agonistico", "agonistico"]);

/** From when to when a certificate runs. */
export const certificateDays = (cert: { issuedOn: string | null; expiresOn: string }) =>
  cert.issuedOn
    ? `${formatDay(cert.issuedOn)} → ${formatDay(cert.expiresOn)}`
    : `${m.med_expires_on()} ${formatDay(cert.expiresOn)}`;

/** The dates of a certificate, wherever one is recorded or checked. The last day follows the issue date. */
export function CertificateForm({
  initial,
  submitLabel,
  onSubmit,
  children,
}: {
  initial?: { kind: string; issuedOn: string | null; expiresOn: string };
  submitLabel: ReactNode;
  onSubmit: (value: { kind: z.output<typeof kind>; issuedOn?: string; expiresOn: string }) => Promise<unknown>;
  /** What else can be done, beside the button that submits. */
  children?: ReactNode;
}) {
  const onDate = today();
  // The last day as worked out here: one that somebody typed is left alone.
  const worked = useRef(initial?.issuedOn ? computeCertificateExpiry(initial.issuedOn) : "");
  const schema = z
    .object({ kind: z.string(), issuedOn: z.union([z.literal(""), z.iso.date()]), expiresOn: z.iso.date() })
    .superRefine((value, ctx) => {
      if (value.issuedOn > onDate) {
        ctx.addIssue({ code: "custom", path: ["issuedOn"], message: m.validation_future_date() });
      }
      const latest = `${Number(onDate.slice(0, 4)) + 2}${onDate.slice(4)}`;
      if (value.expiresOn < value.issuedOn || value.expiresOn > latest) {
        ctx.addIssue({ code: "custom", path: ["expiresOn"], message: m.validation_cert_expiry() });
      }
    });
  const form = useAppForm({
    defaultValues: {
      kind: initial?.kind ?? "non_agonistico",
      issuedOn: initial?.issuedOn ?? "",
      expiresOn: initial?.expiresOn ?? "",
    },
    validators: { onChange: schema },
    onSubmit: async ({ value }) => {
      try {
        await onSubmit({
          kind: kind.parse(value.kind),
          ...(value.issuedOn && { issuedOn: value.issuedOn }),
          expiresOn: value.expiresOn,
        });
      } catch (error) {
        showError(error);
      }
    },
  });
  return (
    <form onSubmit={submit(form)} noValidate className="grid gap-4">
      <form.AppField name="kind">
        {(field) => (
          <field.SelectField label={m.med_kind_label()}>
            <NativeSelectOption value="non_agonistico">{m.med_kind_non_agonistico()}</NativeSelectOption>
            <NativeSelectOption value="agonistico">{m.med_kind_agonistico()}</NativeSelectOption>
          </field.SelectField>
        )}
      </form.AppField>
      <div className="grid gap-4 sm:grid-cols-2">
        <form.AppField
          name="issuedOn"
          listeners={{
            onChange: ({ value }) => {
              const { expiresOn } = form.state.values;
              if (!z.iso.date().safeParse(value).success || (expiresOn && expiresOn !== worked.current)) return;
              worked.current = computeCertificateExpiry(value);
              form.setFieldValue("expiresOn", worked.current);
            },
          }}
        >
          {(field) => (
            <field.TextField label={m.med_issued_on_optional()} type="date" max={onDate} autoComplete="off" />
          )}
        </form.AppField>
        <form.AppField name="expiresOn">
          {(field) => <field.TextField label={m.med_expires_on()} type="date" autoComplete="off" />}
        </form.AppField>
      </div>
      <div className="flex flex-wrap gap-2">
        <form.AppForm>
          <form.SubmitButton>{submitLabel}</form.SubmitButton>
        </form.AppForm>
        {children}
      </div>
    </form>
  );
}

/** An officer writes down a person's certificate, and takes away one written by mistake. */
export function CertificatesDialog({
  orgSlug,
  partyId,
  open,
  onOpenChange,
}: {
  orgSlug: string;
  partyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { data: certs } = useQuery({
    ...orpc.memberships.listMedicalCerts.queryOptions({ input: { orgSlug, partyId } }),
    enabled: open,
  });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.memberships.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.directory.key() }),
    ]);
  const remove = async (certId: string) => {
    try {
      await client.memberships.deleteMedicalCert({ orgSlug, certId });
      await refresh();
      toast.success(m.mem_cert_deleted_toast());
    } catch (error) {
      showError(error);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.portal_tab_certs()}</DialogTitle>
          <DialogDescription>{m.med_dates_only_hint()}</DialogDescription>
        </DialogHeader>
        {certs && certs.length > 0 && (
          <ul className={lines}>
            {certs.map((cert) => (
              <Line
                key={cert.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{medKindLabel(cert.kind)}</span>
                    {cert.status !== "approved" && (
                      <Badge variant={medStatusBadgeVariant(cert.status)}>{medStatusLabel(cert.status)}</Badge>
                    )}
                  </span>
                }
                note={certificateDays(cert)}
              >
                {/* One with a file goes from the certificates page, which asks first: the file is lost for good. */}
                {!cert.fileName && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${m.mem_cert_delete()}: ${certificateDays(cert)}`}
                    onClick={() => void remove(cert.id)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                )}
              </Line>
            ))}
          </ul>
        )}
        <CertificateForm
          submitLabel={m.dir_save()}
          onSubmit={async (value) => {
            await client.memberships.recordMedicalCert({ orgSlug, partyId, ...value });
            await refresh();
            toast.success(m.med_recorded_toast());
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
