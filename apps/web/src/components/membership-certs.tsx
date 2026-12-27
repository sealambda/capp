import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@capp/ui/components/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Download, Eye, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, showError } from "~/components/bookkeeping.tsx";
import { CertificateForm, certificateDays } from "~/components/certificate-form.tsx";
import { medKindLabel } from "~/components/membership.tsx";
import { matchSearch, RejectDialog } from "~/components/membership-review.tsx";
import { triggerFileDownload } from "~/lib/files.ts";
import { client, orpc } from "~/lib/orpc.ts";

export function MedicalCertsTab({
  orgSlug,
  search,
  onPreview,
}: {
  orgSlug: string;
  search: string;
  onPreview: (file: File) => void;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"pending_review" | "approved" | "rejected">("pending_review");
  const options = orpc.memberships.listMedicalCerts.queryOptions({ input: { orgSlug, status } });
  const { data: certs } = useQuery(options);
  const [rejecting, setRejecting] = useState<{ certId: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<{ certId: string; name: string } | null>(null);

  const review = useMutation({
    mutationFn: (params: {
      certId: string;
      decision: "approved" | "rejected";
      kind?: "non_agonistico" | "agonistico";
      issuedOn?: string;
      expiresOn?: string;
      rejectionReason?: string;
    }) => client.memberships.reviewMedicalCert({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async (_res, vars) => {
      setRejecting(null);
      await queryClient.invalidateQueries({ queryKey: orpc.memberships.listMedicalCerts.key() });
      toast.success(vars.decision === "approved" ? m.mem_cert_approved_toast() : m.mem_cert_rejected_toast());
    },
  });

  const remove = useMutation({
    mutationFn: (certId: string) => client.memberships.deleteMedicalCert({ orgSlug, certId }),
    onError: showError,
    onSuccess: async () => {
      setDeleting(null);
      // The person's page and the join request it came with show it too.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.memberships.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.directory.key() }),
      ]);
      toast.success(m.mem_cert_deleted_toast());
    },
  });

  const filtered = (certs ?? []).filter((cert) =>
    matchSearch(search, cert.partyDisplayName, cert.partyEmail, cert.fileName, medKindLabel(cert.kind)),
  );

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h2>{m.mem_tab_certs()}</h2>
          </CardTitle>
          <NativeSelect
            aria-label={m.mem_tab_certs()}
            value={status}
            onChange={(e) => setStatus(e.target.value as "pending_review" | "approved" | "rejected")}
            className="w-44"
          >
            <NativeSelectOption value="pending_review">{m.med_status_pending_review()}</NativeSelectOption>
            <NativeSelectOption value="approved">{m.med_status_approved()}</NativeSelectOption>
            <NativeSelectOption value="rejected">{m.med_status_rejected()}</NativeSelectOption>
          </NativeSelect>
        </CardHeader>
        <CardContent className="grid gap-3">
          {filtered.length === 0 ? (
            <Nothing>{m.mem_empty_certs()}</Nothing>
          ) : (
            filtered.map((cert) => (
              <div key={cert.id} className="grid gap-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="grid gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to="/org/$orgSlug/directory/$partyId"
                        params={{ orgSlug, partyId: cert.partyId }}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {cert.partyDisplayName}
                      </Link>
                      {/* While it waits, its kind and dates are in the form below. */}
                      {cert.status !== "pending_review" && <Badge variant="outline">{medKindLabel(cert.kind)}</Badge>}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {[cert.fileName, cert.status !== "pending_review" && certificateDays(cert), cert.rejectionReason]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {cert.fileName && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              const res = await client.memberships.downloadMedicalCert({ orgSlug, certId: cert.id });
                              onPreview(res.body);
                            } catch (error) {
                              showError(error);
                            }
                          }}
                        >
                          <Eye aria-hidden /> {m.mem_cert_preview()}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            try {
                              const res = await client.memberships.downloadMedicalCert({ orgSlug, certId: cert.id });
                              triggerFileDownload(res.body);
                            } catch (error) {
                              showError(error);
                            }
                          }}
                        >
                          <Download aria-hidden /> {m.med_download()}
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleting({ certId: cert.id, name: cert.partyDisplayName })}
                    >
                      <Trash2 aria-hidden /> {m.mem_cert_delete()}
                    </Button>
                  </div>
                </div>
                {cert.status === "pending_review" && (
                  <div className="border-t pt-3 sm:max-w-md">
                    <CertificateForm
                      initial={cert}
                      submitLabel={
                        <>
                          <Check aria-hidden /> {m.mem_approve()}
                        </>
                      }
                      onSubmit={(value) =>
                        // Refused: the tab says why, and the form stays as it is.
                        review.mutateAsync({ certId: cert.id, decision: "approved", ...value }).catch(() => {})
                      }
                    >
                      <Button
                        variant="ghost"
                        disabled={review.isPending}
                        onClick={() => setRejecting({ certId: cert.id, name: cert.partyDisplayName })}
                      >
                        <X aria-hidden /> {m.mem_reject()}
                      </Button>
                    </CertificateForm>
                  </div>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.mem_cert_delete_title({ name: deleting?.name ?? "" })}</DialogTitle>
            <DialogDescription>{m.mem_cert_delete_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => deleting && remove.mutate(deleting.certId)}
            >
              <Trash2 aria-hidden /> {m.mem_cert_delete()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RejectDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title={m.mem_cert_reject_title({ name: rejecting?.name ?? "" })}
        description={m.mem_cert_reject_description()}
        isPending={review.isPending}
        onConfirm={async (reason) => {
          if (!rejecting) return;
          await review.mutateAsync({ certId: rejecting.certId, decision: "rejected", rejectionReason: reason });
        }}
      />
    </>
  );
}
