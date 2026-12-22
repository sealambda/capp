import { isMinorOn } from "@capp/core";
import { formatDay } from "@capp/i18n/bookkeeping";
import { formatDate } from "@capp/i18n/format";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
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
import { Check, Download, Eye, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, showError, today } from "~/components/bookkeeping.tsx";
import { cardDisplayName } from "~/components/membership.tsx";
import { type CardCatalogItem, matchSearch, RejectDialog } from "~/components/membership-review.tsx";
import { triggerFileDownload } from "~/lib/files.ts";
import { client, orpc } from "~/lib/orpc.ts";

export function RequestsTab({
  orgSlug,
  cardTypes,
  search,
  onPreview,
}: {
  orgSlug: string;
  cardTypes: readonly CardCatalogItem[];
  search: string;
  onPreview: (file: File) => void;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"submitted" | "approved" | "rejected">("submitted");
  const options = orpc.memberships.listRequests.queryOptions({ input: { orgSlug, status } });
  const { data: requests } = useQuery(options);
  const [approveCertMap, setApproveCertMap] = useState<Record<string, boolean>>({});
  const [confirmApprove, setConfirmApprove] = useState<{
    requestId: string;
    name: string;
    email: string;
    cardsText: string;
    mergeIntoPartyId?: string | undefined;
    approveMedicalCert: boolean;
  } | null>(null);
  const [rejecting, setRejecting] = useState<{ requestId: string; name: string } | null>(null);
  const onDate = today();

  const invalidateQueues = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.memberships.listRequests.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.memberships.listPendingPayment.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.memberships.listMedicalCerts.key() }),
    ]);

  const approve = useMutation({
    mutationFn: (params: { requestId: string; mergeIntoPartyId?: string; approveMedicalCert: boolean }) =>
      client.memberships.approveRequest({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async (_res, _vars) => {
      const email = confirmApprove?.email ?? "";
      setConfirmApprove(null);
      await invalidateQueues();
      toast.success(m.mem_approved_toast({ email }));
    },
  });

  const reject = useMutation({
    mutationFn: (params: { requestId: string; reason: string }) =>
      client.memberships.rejectRequest({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async () => {
      setRejecting(null);
      await invalidateQueues();
      toast.success(m.mem_rejected_toast());
    },
  });

  const filtered = (requests ?? []).filter((req) =>
    matchSearch(
      search,
      `${req.applicant.firstName} ${req.applicant.lastName}`,
      req.applicant.email,
      req.applicant.taxCode,
      req.applicant.guardianName,
      ...req.requestedCards.map((code) => cardDisplayName(code, cardTypes)),
    ),
  );

  const matchReasonLabel = (reason: string | null) =>
    reason === "email" ? m.mem_match_email() : reason === "tax_code" ? m.mem_match_tax_code() : (reason ?? "");

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h2>{m.mem_tab_requests()}</h2>
          </CardTitle>
          <NativeSelect
            aria-label={m.mem_tab_requests()}
            value={status}
            onChange={(e) => setStatus(e.target.value as "submitted" | "approved" | "rejected")}
            className="w-44"
          >
            <NativeSelectOption value="submitted">{m.mem_status_submitted()}</NativeSelectOption>
            <NativeSelectOption value="approved">{m.mem_status_approved()}</NativeSelectOption>
            <NativeSelectOption value="rejected">{m.mem_status_rejected()}</NativeSelectOption>
          </NativeSelect>
        </CardHeader>
        <CardContent className="grid gap-3">
          {filtered.length === 0 ? (
            <Nothing>{m.mem_empty_requests()}</Nothing>
          ) : (
            filtered.map((req) => {
              const fullName = `${req.applicant.firstName} ${req.applicant.lastName}`.trim();
              const minor = isMinorOn(req.applicant.birthDate, onDate);
              const cardNames = req.requestedCards.map((code) => cardDisplayName(code, cardTypes));
              const cardsText = `${cardNames.join(", ")} (${req.seasonYear})`;
              return (
                <div key={req.id} className="grid gap-3 rounded-lg border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="grid gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{fullName}</span>
                        {minor && <Badge variant="secondary">{m.join_minor_badge()}</Badge>}
                        <Badge variant="outline">
                          {req.paymentMethodHint === "cash" ? m.join_pay_cash() : m.join_pay_bank_transfer()}
                        </Badge>
                      </div>
                      <div className="text-muted-foreground text-sm">
                        {m.mem_req_born({ date: formatDay(req.applicant.birthDate), place: req.applicant.birthPlace })}
                        {" · "}
                        {m.mem_req_submitted({ date: formatDate(new Date(req.createdAt)) })}
                      </div>
                      {req.applicant.guardianName && (
                        <div className="text-sm">{m.mem_req_guardian({ name: req.applicant.guardianName })}</div>
                      )}
                      <div className="text-muted-foreground text-sm">
                        {req.applicant.email} · {req.applicant.phone}
                        {req.applicant.taxCode ? ` · ${req.applicant.taxCode}` : ""}
                      </div>
                      {req.applicant.initiative && (
                        <div className="text-muted-foreground text-xs">{req.applicant.initiative}</div>
                      )}
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {req.requestedCards.map((code) => (
                          <Badge key={code} variant="secondary">
                            {cardDisplayName(code, cardTypes)} · {req.seasonYear}
                          </Badge>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {req.hasSignedPdf && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              try {
                                const res = await client.memberships.downloadRequestPdf({ orgSlug, requestId: req.id });
                                onPreview(res.body);
                              } catch (error) {
                                showError(error);
                              }
                            }}
                          >
                            <Eye aria-hidden /> PDF
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              try {
                                const res = await client.memberships.downloadRequestPdf({ orgSlug, requestId: req.id });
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
                      {req.hasMedicalCert && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              try {
                                const res = await client.memberships.downloadRequestMedicalCert({
                                  orgSlug,
                                  requestId: req.id,
                                });
                                onPreview(res.body);
                              } catch (error) {
                                showError(error);
                              }
                            }}
                          >
                            <Eye aria-hidden /> {m.portal_tab_certs()}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              try {
                                const res = await client.memberships.downloadRequestMedicalCert({
                                  orgSlug,
                                  requestId: req.id,
                                });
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
                    </div>
                  </div>

                  {req.matchedParty && (
                    <Alert>
                      <AlertTitle>
                        {m.mem_merge_match({
                          reason: matchReasonLabel(req.matchReason),
                          name: req.matchedParty.displayName,
                        })}
                      </AlertTitle>
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>
                          {req.matchedParty.email ?? ""}{" "}
                          {req.matchedParty.taxCode ? `· ${req.matchedParty.taxCode}` : ""}
                        </span>
                        <Link
                          to="/org/$orgSlug/directory/$partyId"
                          params={{ orgSlug, partyId: req.matchedParty.id }}
                          className="underline underline-offset-4"
                        >
                          {req.matchedParty.displayName}
                        </Link>
                      </AlertDescription>
                    </Alert>
                  )}

                  {req.status === "submitted" && (
                    <div className="grid gap-3 border-t pt-3">
                      {req.hasMedicalCert && req.medicalCertIssuedOn && (
                        <label htmlFor={`approve-cert-${req.id}`} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            id={`approve-cert-${req.id}`}
                            checked={Boolean(approveCertMap[req.id])}
                            onCheckedChange={(v) => setApproveCertMap((cur) => ({ ...cur, [req.id]: Boolean(v) }))}
                          />
                          <span>{m.mem_req_approve_cert({ date: formatDay(req.medicalCertIssuedOn) })}</span>
                        </label>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        {req.matchedParty && (
                          <Button
                            size="sm"
                            disabled={approve.isPending}
                            onClick={() =>
                              setConfirmApprove({
                                requestId: req.id,
                                name: fullName,
                                email: req.applicant.email,
                                cardsText,
                                mergeIntoPartyId: req.matchedParty?.id,
                                approveMedicalCert: Boolean(approveCertMap[req.id]),
                              })
                            }
                          >
                            <Check aria-hidden /> {m.mem_merge_and_approve()}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant={req.matchedParty ? "outline" : "default"}
                          disabled={approve.isPending}
                          onClick={() =>
                            setConfirmApprove({
                              requestId: req.id,
                              name: fullName,
                              email: req.applicant.email,
                              cardsText,
                              approveMedicalCert: Boolean(approveCertMap[req.id]),
                            })
                          }
                        >
                          <Check aria-hidden /> {req.matchedParty ? m.mem_approve_new() : m.mem_approve()}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={reject.isPending}
                          onClick={() => setRejecting({ requestId: req.id, name: fullName })}
                        >
                          <X aria-hidden /> {m.mem_reject()}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Approving creates/updates a profile, posts a charge and emails payment instructions: confirm what happens. */}
      <Dialog open={confirmApprove !== null} onOpenChange={(open) => !open && setConfirmApprove(null)}>
        <DialogContent>
          {confirmApprove && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {confirmApprove.mergeIntoPartyId
                    ? m.mem_approve_merge_dialog_title({ name: confirmApprove.name })
                    : m.mem_approve_dialog_title({ name: confirmApprove.name })}
                </DialogTitle>
                <DialogDescription>
                  {(confirmApprove.mergeIntoPartyId ? m.mem_approve_merge_dialog_body : m.mem_approve_dialog_body)({
                    cards: confirmApprove.cardsText,
                    email: confirmApprove.email,
                  })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
                <Button
                  disabled={approve.isPending}
                  onClick={() =>
                    void approve.mutate({
                      requestId: confirmApprove.requestId,
                      ...(confirmApprove.mergeIntoPartyId ? { mergeIntoPartyId: confirmApprove.mergeIntoPartyId } : {}),
                      approveMedicalCert: confirmApprove.approveMedicalCert,
                    })
                  }
                >
                  <Check aria-hidden /> {confirmApprove.mergeIntoPartyId ? m.mem_merge_and_approve() : m.mem_approve()}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <RejectDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title={m.mem_reject_dialog_title({ name: rejecting?.name ?? "" })}
        description={m.mem_reject_dialog_description()}
        isPending={reject.isPending}
        onConfirm={async (reason) => {
          if (!rejecting) return;
          await reject.mutateAsync({ requestId: rejecting.requestId, reason });
        }}
      />
    </>
  );
}
