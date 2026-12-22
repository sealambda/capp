import { isMinorOn } from "@capp/core";
import { formatDay } from "@capp/i18n/bookkeeping";
import { formatDate } from "@capp/i18n/format";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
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
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@capp/ui/components/tabs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Check, Download, Eye, X } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Nothing, PageHeader, RouteError, showError, today } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { CertPreviewDialog, cardDisplayName, medKindLabel } from "~/components/membership.tsx";
import { triggerFileDownload } from "~/lib/files.ts";
import { client, orpc } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/memberships")({
  beforeLoad: ({ context: { organization }, params: { orgSlug } }) => {
    if (organization.role !== "owner" && organization.role !== "admin") {
      throw redirect({
        to: "/org/$orgSlug",
        params: { orgSlug },
      });
    }
  },
  head: () => ({
    meta: [{ title: `${m.mem_title()} · capp` }],
  }),
  errorComponent: RouteError,
  component: MembershipsWorkbench,
});

type CardCatalogItem = { code: string; name: string };

const matchSearch = (query: string, ...parts: (string | null | undefined)[]) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return parts.some((part) => part?.toLowerCase().includes(needle));
};

function MembershipsWorkbench() {
  const { orgSlug } = Route.useParams();
  const [search, setSearch] = useState("");
  const [previewFile, setPreviewFile] = useState<File | null>(null);

  const cardTypesQuery = useQuery(
    orpc.memberships.listCardTypes.queryOptions({ input: { orgSlug, activeOnly: false } }),
  );
  const waitingRequests = useQuery(
    orpc.memberships.listRequests.queryOptions({ input: { orgSlug, status: "submitted" } }),
  );
  const pendingCards = useQuery(orpc.memberships.listPendingPayment.queryOptions({ input: { orgSlug } }));
  const waitingFederation = useQuery(
    orpc.memberships.listFederationCards.queryOptions({ input: { orgSlug, status: "to_issue" } }),
  );
  const waitingCerts = useQuery(
    orpc.memberships.listMedicalCerts.queryOptions({ input: { orgSlug, status: "pending_review" } }),
  );

  const cardTypes = cardTypesQuery.data ?? [];
  const reqCount = waitingRequests.data?.length ?? 0;
  const pendingPeopleCount = new Set((pendingCards.data ?? []).map((card) => `${card.partyId}:${card.seasonYear}`))
    .size;
  const fedCount = waitingFederation.data?.length ?? 0;
  const certCount = waitingCerts.data?.length ?? 0;
  const totalWaiting = reqCount + pendingPeopleCount + fedCount + certCount;

  const description =
    totalWaiting > 0 ? m.mem_summary_waiting({ count: String(totalWaiting) }) : m.mem_summary_all_clear();

  return (
    <>
      <PageHeader title={m.mem_title()} description={description} />

      <div className="sm:max-w-sm">
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={m.mem_search_placeholder()}
          aria-label={m.mem_search_placeholder()}
        />
      </div>

      <Tabs defaultValue="requests" className="grid gap-4">
        {/* More tabs than a phone is wide: the strip scrolls sideways, as the directory's does. */}
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="requests" className="gap-1.5">
              <span>{m.mem_tab_requests()}</span>
              {reqCount > 0 && <Badge variant="secondary">{reqCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="pending" className="gap-1.5">
              <span>{m.mem_tab_pending()}</span>
              {pendingPeopleCount > 0 && <Badge variant="secondary">{pendingPeopleCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="federation" className="gap-1.5">
              <span>{m.mem_tab_federation()}</span>
              {fedCount > 0 && <Badge variant="secondary">{fedCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="certs" className="gap-1.5">
              <span>{m.mem_tab_certs()}</span>
              {certCount > 0 && <Badge variant="secondary">{certCount}</Badge>}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="requests">
          <RequestsTab orgSlug={orgSlug} cardTypes={cardTypes} search={search} onPreview={setPreviewFile} />
        </TabsContent>
        <TabsContent value="pending">
          <PendingPaymentTab orgSlug={orgSlug} cardTypes={cardTypes} search={search} />
        </TabsContent>
        <TabsContent value="federation">
          <FederationCardsTab orgSlug={orgSlug} cardTypes={cardTypes} search={search} />
        </TabsContent>
        <TabsContent value="certs">
          <MedicalCertsTab orgSlug={orgSlug} search={search} onPreview={setPreviewFile} />
        </TabsContent>
      </Tabs>

      <CertPreviewDialog file={previewFile} onClose={() => setPreviewFile(null)} />
    </>
  );
}

const rejectReasonSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

function RejectDialog({
  open,
  onOpenChange,
  title,
  description,
  isPending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  isPending: boolean;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const form = useAppForm({
    defaultValues: { reason: "" },
    validators: { onChange: rejectReasonSchema },
    onSubmit: async ({ value, formApi }) => {
      await onConfirm(value.reason.trim());
      formApi.reset();
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit(form)} noValidate>
          <FieldGroup>
            <form.AppField name="reason">
              {(field) => <field.TextField label={m.mem_reject_reason()} rows={3} />}
            </form.AppField>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
              <form.AppForm>
                <form.SubmitButton variant="destructive" disabled={isPending}>
                  <X aria-hidden /> {m.mem_reject()}
                </form.SubmitButton>
              </form.AppForm>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RequestsTab({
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

function PendingPaymentTab({
  orgSlug,
  cardTypes,
  search,
}: {
  orgSlug: string;
  cardTypes: readonly CardCatalogItem[];
  search: string;
}) {
  const { data: cards } = useQuery(orpc.memberships.listPendingPayment.queryOptions({ input: { orgSlug } }));

  const groups = new Map<
    string,
    {
      partyId: string;
      partyDisplayName: string;
      partyEmail: string | null;
      seasonYear: number;
      cards: NonNullable<typeof cards>;
    }
  >();
  for (const card of cards ?? []) {
    const key = `${card.partyId}:${card.seasonYear}`;
    const existing = groups.get(key);
    if (existing) existing.cards.push(card);
    else {
      groups.set(key, {
        partyId: card.partyId,
        partyDisplayName: card.partyDisplayName,
        partyEmail: card.partyEmail,
        seasonYear: card.seasonYear,
        cards: [card],
      });
    }
  }

  const filtered = [...groups.values()].filter((group) =>
    matchSearch(
      search,
      group.partyDisplayName,
      group.partyEmail,
      ...group.cards.map((c) => cardDisplayName(c.cardType, cardTypes)),
    ),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.mem_tab_pending()}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <Nothing>{m.mem_empty_pending()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {filtered.map((group) => {
              const names = group.cards.map((c) => cardDisplayName(c.cardType, cardTypes));
              const first = group.cards[0];
              return (
                <li key={`${group.partyId}:${group.seasonYear}`}>
                  <Item variant="outline">
                    <ItemContent>
                      <ItemTitle className="flex flex-wrap items-center gap-2">
                        <Link
                          to="/org/$orgSlug/directory/$partyId"
                          params={{ orgSlug, partyId: group.partyId }}
                          className="underline-offset-4 hover:underline"
                        >
                          {group.partyDisplayName}
                        </Link>
                        {names.map((name) => (
                          <Badge key={name} variant="secondary">
                            {name} · {group.seasonYear}
                          </Badge>
                        ))}
                      </ItemTitle>
                      {first && (
                        <ItemDescription>
                          {m.portal_card_valid_range({
                            from: formatDay(first.validFrom),
                            to: formatDay(first.validTo),
                          })}
                          {group.partyEmail ? ` · ${group.partyEmail}` : ""}
                        </ItemDescription>
                      )}
                    </ItemContent>
                    <ItemActions>
                      <Link
                        to="/org/$orgSlug/bookkeeping/new/$recipeId"
                        params={{ orgSlug, recipeId: "member_payment" }}
                        search={{ party: group.partyId }}
                        className={buttonVariants({ size: "sm", variant: "outline" })}
                      >
                        {m.mem_record_payment()}
                      </Link>
                    </ItemActions>
                  </Item>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FederationCardsTab({
  orgSlug,
  cardTypes,
  search,
}: {
  orgSlug: string;
  cardTypes: readonly CardCatalogItem[];
  search: string;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"to_issue" | "issued" | "all">("to_issue");
  const options = orpc.memberships.listFederationCards.queryOptions({ input: { orgSlug, status } });
  const { data: cards } = useQuery(options);
  const [numbers, setNumbers] = useState<Record<string, string>>({});

  const issue = useMutation({
    mutationFn: (params: { membershipId: string; externalCardNumber: string }) =>
      client.memberships.markCardIssued({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.memberships.listFederationCards.key() });
      toast.success(m.mem_card_issued_toast());
    },
  });

  const filtered = (cards ?? []).filter((card) =>
    matchSearch(
      search,
      card.partyDisplayName,
      card.partyEmail,
      card.partyTaxCode,
      cardDisplayName(card.cardType, cardTypes),
      card.externalCardNumber,
    ),
  );

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>
          <h2>{m.mem_tab_federation()}</h2>
        </CardTitle>
        <NativeSelect
          aria-label={m.mem_tab_federation()}
          value={status}
          onChange={(e) => setStatus(e.target.value as "to_issue" | "issued" | "all")}
          className="w-40"
        >
          <NativeSelectOption value="to_issue">{m.mem_status_to_issue()}</NativeSelectOption>
          <NativeSelectOption value="issued">{m.mem_status_issued()}</NativeSelectOption>
          <NativeSelectOption value="all">{m.dir_filter_any()}</NativeSelectOption>
        </NativeSelect>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <Nothing>{m.mem_empty_federation()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {filtered.map((card) => {
              const cardName = cardDisplayName(card.cardType, cardTypes);
              return (
                <li key={card.id}>
                  <Item variant="outline">
                    <ItemContent>
                      <ItemTitle className="flex flex-wrap items-center gap-2">
                        <Link
                          to="/org/$orgSlug/directory/$partyId"
                          params={{ orgSlug, partyId: card.partyId }}
                          className="underline-offset-4 hover:underline"
                        >
                          {card.partyDisplayName}
                        </Link>
                        <Badge variant="secondary">
                          {cardName} · {card.seasonYear}
                        </Badge>
                      </ItemTitle>
                      <ItemDescription>
                        {card.partyTaxCode ?? card.partyEmail ?? "—"} ·{" "}
                        {m.portal_card_valid_range({
                          from: formatDay(card.validFrom),
                          to: formatDay(card.validTo),
                        })}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label={m.mem_card_number_for({ name: card.partyDisplayName, card: cardName })}
                        placeholder={m.mem_card_number()}
                        value={numbers[card.id] ?? card.externalCardNumber ?? ""}
                        onChange={(e) => setNumbers((cur) => ({ ...cur, [card.id]: e.target.value }))}
                        className="w-40"
                      />
                      <Button
                        size="sm"
                        disabled={!(numbers[card.id] ?? card.externalCardNumber)?.trim() || issue.isPending}
                        onClick={() =>
                          void issue.mutate({
                            membershipId: card.id,
                            externalCardNumber: (numbers[card.id] ?? card.externalCardNumber ?? "").trim(),
                          })
                        }
                      >
                        {m.mem_mark_issued()}
                      </Button>
                    </ItemActions>
                  </Item>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function MedicalCertsTab({
  orgSlug,
  search,
  onPreview,
}: {
  orgSlug: string;
  search: string;
  onPreview: (file: File) => void;
}) {
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const [status, setStatus] = useState<"pending_review" | "approved" | "rejected">("pending_review");
  const options = orpc.memberships.listMedicalCerts.queryOptions({ input: { orgSlug, status } });
  const { data: certs } = useQuery(options);
  const [issuedDates, setIssuedDates] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<{ certId: string; name: string } | null>(null);
  const onDate = today();

  const review = useMutation({
    mutationFn: (params: {
      certId: string;
      decision: "approved" | "rejected";
      issuedOn?: string;
      rejectionReason?: string;
    }) => client.memberships.reviewMedicalCert({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async (_res, vars) => {
      setRejecting(null);
      await queryClient.invalidateQueries({ queryKey: orpc.memberships.listMedicalCerts.key() });
      toast.success(vars.decision === "approved" ? m.mem_cert_approved_toast() : m.mem_cert_rejected_toast());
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
            <NativeSelectOption value="approved">{m.mem_status_approved()}</NativeSelectOption>
            <NativeSelectOption value="rejected">{m.mem_status_rejected()}</NativeSelectOption>
          </NativeSelect>
        </CardHeader>
        <CardContent className="grid gap-3">
          {filtered.length === 0 ? (
            <Nothing>{m.mem_empty_certs()}</Nothing>
          ) : (
            filtered.map((cert) => {
              const dateId = `${idPrefix}-${cert.id}`;
              return (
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
                        <Badge variant="outline">{medKindLabel(cert.kind)}</Badge>
                      </div>
                      <div className="text-muted-foreground text-xs">
                        {cert.fileName} · {formatDay(cert.issuedOn)} → {formatDay(cert.expiresOn)}
                        {cert.rejectionReason ? ` · ${cert.rejectionReason}` : ""}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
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
                    </div>
                  </div>
                  {cert.status === "pending_review" && (
                    <div className="flex flex-wrap items-end gap-2 border-t pt-3">
                      <Field className="w-44">
                        <FieldLabel htmlFor={dateId}>{m.med_issued_on()}</FieldLabel>
                        <Input
                          id={dateId}
                          type="date"
                          max={onDate}
                          value={issuedDates[cert.id] ?? cert.issuedOn}
                          onChange={(e) => setIssuedDates((cur) => ({ ...cur, [cert.id]: e.target.value }))}
                        />
                      </Field>
                      <Button
                        size="sm"
                        disabled={review.isPending}
                        onClick={() =>
                          void review.mutate({
                            certId: cert.id,
                            decision: "approved",
                            issuedOn: issuedDates[cert.id] ?? cert.issuedOn,
                          })
                        }
                      >
                        <Check aria-hidden /> {m.mem_approve()}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={review.isPending}
                        onClick={() => setRejecting({ certId: cert.id, name: cert.partyDisplayName })}
                      >
                        <X aria-hidden /> {m.mem_reject()}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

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
