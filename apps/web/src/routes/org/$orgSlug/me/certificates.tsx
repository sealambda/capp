import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { createFileRoute } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, PageHeader, showError } from "~/components/bookkeeping.tsx";
import { CertificateForm, certificateDays } from "~/components/certificate-form.tsx";
import { medKindLabel, medStatusBadgeVariant, medStatusLabel } from "~/components/membership.tsx";
import { Line, lines } from "~/components/party-section.tsx";
import { requirePerson, usePersonal } from "~/components/personal.tsx";
import { triggerFileDownload } from "~/lib/files.ts";
import { client } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

export const Route = createFileRoute("/org/$orgSlug/me/certificates")({
  head: () => pageTitle(m.portal_tab_certs()),
  beforeLoad: requirePerson,
  component: CertificatesPage,
});

function CertificatesPage() {
  const { orgSlug, partyId, data, refresh } = usePersonal();
  const { medicalCerts: certs, medicalCertSummary: summary } = data;
  // A new form after each certificate that was sent.
  const [sent, setSent] = useState(0);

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
            <h2>{m.med_send_title()}</h2>
            <Badge variant={medStatusBadgeVariant(summary.status)}>{medStatusLabel(summary.status)}</Badge>
          </CardTitle>
          <CardDescription>
            {summary.expiresOn && `${m.med_expires_on()}: ${formatDay(summary.expiresOn)}. `}
            {m.med_send_hint()} {m.med_kind_hint()}
          </CardDescription>
        </CardHeader>
        <CardContent className="sm:max-w-md">
          <CertificateForm
            key={sent}
            submitLabel={m.med_send()}
            onSubmit={async (value) => {
              const cert = await client.memberships.recordMedicalCert({ orgSlug, partyId, ...value });
              await refresh();
              setSent((count) => count + 1);
              toast.success(cert.status === "approved" ? m.med_recorded_toast() : m.med_sent_toast());
            }}
          />
        </CardContent>
      </Card>

      {certs.length === 0 ? (
        <Nothing>{m.portal_certs_empty()}</Nothing>
      ) : (
        <ul className={lines}>
          {certs.map((cert) => (
            <Line
              key={cert.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span>{medKindLabel(cert.kind)}</span>
                  <Badge variant={medStatusBadgeVariant(cert.status)}>{medStatusLabel(cert.status)}</Badge>
                </span>
              }
              note={[certificateDays(cert), cert.rejectionReason].filter(Boolean).join(" · ")}
            >
              {cert.fileName && (
                <Button variant="outline" size="sm" onClick={() => void download(cert.id)}>
                  <Download aria-hidden /> {m.med_download()}
                </Button>
              )}
            </Line>
          ))}
        </ul>
      )}
    </>
  );
}
