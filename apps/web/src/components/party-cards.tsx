import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@capp/ui/components/collapsible";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, showError, today, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { CertificatesDialog } from "~/components/certificate-form.tsx";
import { type IdentifierDraft, IdentifiersEditor, identifierKindLabel } from "~/components/crm.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { medStatusLabel, useCardName } from "~/components/membership.tsx";
import { Line, lines, type Profile, queries, Section } from "~/components/party-section.tsx";
import { client } from "~/lib/orpc.ts";
import { editsOf } from "~/lib/person-values.ts";

/** Days before the end when something is called about to expire: the server's, for certificates. */
const SOON_DAYS = 30;

/** Until when a card or a document is good, and whether that is over or near. */
function Until({ date, note }: { date: string; note?: string }) {
  const soon = new Date(`${today()}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + SOON_DAYS);
  return (
    <>
      {date < today() ? (
        <Badge variant="destructive">{m.doc_expired()}</Badge>
      ) : (
        date <= soon.toISOString().slice(0, 10) && <Badge variant="outline">{m.med_status_expiring_soon()}</Badge>
      )}
      <span className="text-muted-foreground">{note ?? `${m.crm_id_expires_on()} ${formatDay(date)}`}</span>
    </>
  );
}

export function CardsTab({ orgSlug, profile, officer }: { orgSlug: string; profile: Profile; officer: boolean }) {
  const cardName = useCardName(orgSlug);
  const [editing, setEditing] = useState(false);
  const [certificates, setCertificates] = useState(false);
  const [removing, setRemoving] = useState<Profile["memberships"][number] | null>(null);
  const refresh = useRefreshBooks();
  const { medicalCert, identifiers } = profile;
  // A card past its last day keeps its status: what tells it apart is the date.
  const isPast = (card: Profile["memberships"][number]) => card.graceUntil < today();
  const past = profile.memberships.filter(isPast);
  const card = (row: Profile["memberships"][number]) => (
    <Line
      key={row.id}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>{m.dir_card({ card: cardName(row.cardType), year: row.seasonYear })}</span>
          <Badge variant={row.status === "active" ? "secondary" : "outline"}>
            {row.status === "active" ? m.mem_status_active() : m.mem_status_pending_payment()}
          </Badge>
          {row.federationStatus === "to_issue" && <Badge variant="outline">{m.mem_status_to_issue()}</Badge>}
        </span>
      }
      note={row.externalCardNumber}
    >
      <Until date={row.validTo} />
      {/* A card that was sold goes with its operation; one that came with an import has none. */}
      {officer && !row.sourceOperationId && row.status === "active" && (
        <Button variant="ghost" size="icon-sm" aria-label={m.doc_card_remove()} onClick={() => setRemoving(row)}>
          <Trash2 aria-hidden />
        </Button>
      )}
    </Line>
  );
  return (
    <>
      <Section
        title={m.doc_title()}
        action={
          officer && (
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              <Pencil aria-hidden /> {m.doc_edit()}
            </Button>
          )
        }
      >
        <ul className={lines}>
          {profile.memberships.filter((row) => !isPast(row)).map(card)}
          {profile.kind === "person" && (
            <Line title={m.portal_tab_certs()}>
              {medicalCert.expiresOn && (medicalCert.valid || medicalCert.status === "expired") ? (
                <Until date={medicalCert.expiresOn} />
              ) : (
                <Badge variant="outline">{medStatusLabel(medicalCert.status)}</Badge>
              )}
              {officer && (
                <Button variant="outline" size="sm" onClick={() => setCertificates(true)}>
                  {m.med_record()}
                </Button>
              )}
            </Line>
          )}
          {identifiers.map((document) => (
            <Line
              key={document.id}
              title={identifierKindLabel(document.kind)}
              note={[document.value, document.issuer].filter(Boolean).join(" · ")}
            >
              {document.expiresOn && <Until date={document.expiresOn} />}
            </Line>
          ))}
        </ul>
        {past.length > 0 && (
          <Collapsible className="grid gap-2">
            <CollapsibleTrigger render={<Button variant="ghost" className="justify-self-start" />}>
              {m.portal_cards_past({ count: past.length })}
              <ChevronDown className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className={lines}>{past.map(card)}</ul>
            </CollapsibleContent>
          </Collapsible>
        )}
      </Section>
      <Section
        title={m.crs_title()}
        action={
          profile.outingsLeft !== 0 && (
            <Badge variant="secondary">{m.crs_outings_left({ count: profile.outingsLeft })}</Badge>
          )
        }
      >
        {profile.enrollments.length === 0 ? (
          <Nothing>{m.dir_none()}</Nothing>
        ) : (
          <ul className={lines}>
            {profile.enrollments.map((enrollment) => (
              <Line
                key={enrollment.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{enrollment.courseName}</span>
                    {(enrollment.variantName || enrollment.variant) && (
                      <Badge variant="outline">{enrollment.variantName ?? enrollment.variant}</Badge>
                    )}
                  </span>
                }
              >
                {enrollment.startDate && (
                  <span className="text-muted-foreground">{formatDay(enrollment.startDate)}</span>
                )}
              </Line>
            ))}
          </ul>
        )}
      </Section>
      <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.doc_card_remove()}</DialogTitle>
            <DialogDescription>
              {removing &&
                m.doc_card_remove_hint({
                  card: m.dir_card({ card: cardName(removing.cardType), year: removing.seasonYear }),
                })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!removing) return;
                try {
                  await client.memberships.removeImportedCard({ orgSlug, membershipId: removing.id });
                  await refresh();
                  setRemoving(null);
                  toast.success(m.dir_saved());
                } catch (error) {
                  showError(error);
                }
              }}
            >
              <Trash2 aria-hidden /> {m.doc_card_remove()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CertificatesDialog orgSlug={orgSlug} partyId={profile.id} open={certificates} onOpenChange={setCertificates} />
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{m.doc_edit()}</DialogTitle>
          </DialogHeader>
          <DocumentsForm orgSlug={orgSlug} profile={profile} onDone={() => setEditing(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

const draftsOf = (profile: Profile) =>
  profile.identifiers.map(
    ({ id, kind, value, issuer, issuedOn, expiresOn, isPrimary }): IdentifierDraft => ({
      id,
      kind,
      value,
      issuer: issuer ?? "",
      issuedOn: issuedOn ?? "",
      expiresOn: expiresOn ?? "",
      isPrimary,
    }),
  );

/** The list as the API takes it, without the rows added and never filled in. */
const patchOf = (drafts: IdentifierDraft[]) => ({
  identifiers: drafts
    .filter((draft) => draft.value.trim() !== "")
    .map((draft) => ({
      ...draft,
      issuer: draft.issuer || null,
      issuedOn: draft.issuedOn || null,
      expiresOn: draft.expiresOn || null,
    })),
  consents: {},
});

function DocumentsForm({ orgSlug, profile, onDone }: { orgSlug: string; profile: Profile; onDone: () => void }) {
  const refresh = useRefreshBooks();
  const queryClient = useQueryClient();
  // What the server had when the form was opened: what differs from it is what changed.
  const [saved] = useState(() => draftsOf(profile));
  const form = useAppForm({
    defaultValues: { identifiers: saved },
    onSubmit: async ({ value }) => {
      try {
        const now = await queryClient.fetchQuery({ ...queries(orgSlug, profile.id).profile, staleTime: 0 });
        const edits = editsOf(patchOf(saved), patchOf(value.identifiers), patchOf(draftsOf(now)));
        await client.directory.updateParty({ orgSlug, id: profile.id, ...edits });
        await refresh();
        toast.success(m.dir_saved());
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  return (
    <form className="grid gap-4" onSubmit={submit(form)} noValidate>
      <form.AppField name="identifiers">
        {(field) => <IdentifiersEditor items={field.state.value} onChange={field.handleChange} />}
      </form.AppField>
      <form.AppForm>
        <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
      </form.AppForm>
    </form>
  );
}
