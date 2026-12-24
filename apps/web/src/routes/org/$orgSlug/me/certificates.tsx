import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { createFileRoute } from "@tanstack/react-router";
import { Download, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Nothing, PageHeader, showError, today } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { certFileErrorMessage, medKindLabel, medStatusBadgeVariant, medStatusLabel } from "~/components/membership.tsx";
import { requirePerson, usePersonal } from "~/components/personal.tsx";
import {
  ALLOWED_CERT_ACCEPT,
  type CertFileError,
  fileToUploadPayload,
  triggerFileDownload,
  validateCertFile,
} from "~/lib/files.ts";
import { client } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/me/certificates")({
  beforeLoad: requirePerson,
  component: CertificatesPage,
});

function CertificatesPage() {
  const { orgSlug, partyId, data, refresh } = usePersonal();
  const { medicalCerts: certs, medicalCertSummary: summary } = data;
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<CertFileError | "required" | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onDate = today();

  const certSchema = z
    .object({
      kind: z.enum(["non_agonistico", "agonistico"]),
      issuedOn: z.iso.date(),
    })
    .superRefine((val, ctx) => {
      if (val.issuedOn > onDate) {
        ctx.addIssue({ code: "custom", path: ["issuedOn"], message: m.validation_future_date() });
      }
    });

  const form = useAppForm({
    defaultValues: {
      kind: "non_agonistico" as "non_agonistico" | "agonistico",
      issuedOn: "",
    },
    validators: { onChange: certSchema },
    onSubmit: async ({ value, formApi }) => {
      if (!file) {
        setFileError("required");
        fileInputRef.current?.focus();
        return;
      }
      if (fileError) return;
      try {
        const payload = await fileToUploadPayload(file);
        await client.memberships.uploadMedicalCert({
          orgSlug,
          partyId,
          kind: value.kind,
          issuedOn: value.issuedOn,
          file: payload,
        });
        setFile(null);
        setFileError(null);
        if (fileInputRef.current) fileInputRef.current.value = "";
        formApi.reset();
        await refresh();
        toast.success(m.med_uploaded_toast());
      } catch (error) {
        showError(error);
      }
    },
  });

  const download = async (certId: string) => {
    try {
      const res = await client.memberships.downloadMedicalCert({ orgSlug, certId });
      triggerFileDownload(res.body);
    } catch (error) {
      showError(error);
    }
  };

  return (
    <>
      <PageHeader title={m.portal_tab_certs()} />
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <h2>{m.med_upload_title()}</h2>
            <Badge variant={medStatusBadgeVariant(summary.status)}>{medStatusLabel(summary.status)}</Badge>
          </CardTitle>
          {summary.expiresOn && (
            <CardDescription>
              {m.med_expires_on()}: {formatDay(summary.expiresOn)}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          <form onSubmit={submit(form)} noValidate className="sm:max-w-md">
            <FieldGroup>
              <form.AppField name="kind">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor="cert-kind">{m.med_kind_label()}</FieldLabel>
                    <NativeSelect
                      id="cert-kind"
                      className="w-full"
                      value={field.state.value}
                      onChange={(e) =>
                        field.handleChange(e.target.value === "agonistico" ? "agonistico" : "non_agonistico")
                      }
                    >
                      <NativeSelectOption value="non_agonistico">{m.med_kind_non_agonistico()}</NativeSelectOption>
                      <NativeSelectOption value="agonistico">{m.med_kind_agonistico()}</NativeSelectOption>
                    </NativeSelect>
                    <FieldDescription>{m.med_kind_hint()}</FieldDescription>
                  </Field>
                )}
              </form.AppField>

              <form.AppField name="issuedOn">
                {(field) => <field.TextField label={m.med_issued_on()} type="date" max={onDate} autoComplete="off" />}
              </form.AppField>

              <Field data-invalid={fileError ? true : undefined}>
                <FieldLabel htmlFor="cert-file">{m.med_file_label()}</FieldLabel>
                <Input
                  ref={fileInputRef}
                  id="cert-file"
                  type="file"
                  accept={ALLOWED_CERT_ACCEPT}
                  aria-invalid={fileError ? true : undefined}
                  onChange={(e) => {
                    const picked = e.target.files?.[0] ?? null;
                    if (!picked) {
                      setFile(null);
                      setFileError(null);
                      return;
                    }
                    const err = validateCertFile(picked);
                    if (err) {
                      setFile(null);
                      setFileError(err);
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    } else {
                      setFileError(null);
                      setFile(picked);
                    }
                  }}
                />
                {file && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
                    <span>{m.join_cert_file_selected({ name: file.name })}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setFile(null);
                        setFileError(null);
                        if (fileInputRef.current) fileInputRef.current.value = "";
                      }}
                    >
                      <X aria-hidden /> {m.join_cert_remove_file()}
                    </Button>
                  </div>
                )}
                {fileError && (
                  <FieldError>
                    {fileError === "required" ? m.validation_required() : certFileErrorMessage(fileError)}
                  </FieldError>
                )}
              </Field>

              <form.AppForm>
                <form.SubmitButton className="justify-self-start">
                  <Upload aria-hidden /> {m.med_upload_title()}
                </form.SubmitButton>
              </form.AppForm>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>

      {certs.length === 0 ? (
        <Nothing>{m.portal_certs_empty()}</Nothing>
      ) : (
        <ul className="grid gap-2">
          {certs.map((cert) => (
            <li key={cert.id}>
              <Item variant="outline">
                <ItemContent>
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    <span>{cert.fileName}</span>
                    <Badge variant="outline">{medKindLabel(cert.kind)}</Badge>
                    <Badge variant={medStatusBadgeVariant(cert.status)}>{medStatusLabel(cert.status)}</Badge>
                  </ItemTitle>
                  <ItemDescription>
                    {formatDay(cert.issuedOn)} → {formatDay(cert.expiresOn)}
                    {cert.rejectionReason ? ` · ${cert.rejectionReason}` : ""}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button variant="outline" size="sm" onClick={() => void download(cert.id)}>
                    <Download aria-hidden /> {m.med_download()}
                  </Button>
                </ItemActions>
              </Item>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
