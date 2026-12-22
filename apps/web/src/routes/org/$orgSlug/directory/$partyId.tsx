import type { AppRouterClient } from "@capp/api";
import { PARTY_TAGS } from "@capp/api/schemas";
import { formatCents, formatDay, optionLabel, recipeTitle } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { FieldDescription, FieldGroup, FieldLabel, Field as FieldRow } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { Textarea } from "@capp/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Archive, ArchiveRestore } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  Chips,
  Figure,
  Nothing,
  OpenItemLine,
  OperationList,
  RouteError,
  row,
  showError,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import {
  type AddressDraft,
  AddressesEditor,
  ConsentsEditor,
  type ContactDraft,
  ContactsEditor,
  type IdentifierDraft,
  IdentifiersEditor,
  LoginEmailNotice,
} from "~/components/crm.tsx";
import { accessLabel, InstructorCard, LinkTabs, roleLabel, tagLabel } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { useCardName } from "~/components/membership.tsx";
import { allocateInOrder } from "~/lib/money.ts";
import { client, orpc } from "~/lib/orpc.ts";

// One person or company: what they owe and are owed, their details, cards and courses, and
// whether they can sign in to the dashboard.

const queries = (orgSlug: string, partyId: string) => ({
  profile: orpc.directory.getPartyProfile.queryOptions({ input: { orgSlug, id: partyId } }),
  statement: orpc.bookkeeping.partyStatement.queryOptions({ input: { orgSlug, partyId } }),
  history: orpc.bookkeeping.listOperations.queryOptions({ input: { orgSlug, partyId, limit: 30 } }),
});

export const Route = createFileRoute("/org/$orgSlug/directory/$partyId")({
  validateSearch: z.object({ tab: z.enum(["statement", "details", "cards", "access"]).optional() }),
  loader: ({ context: { queryClient }, params: { orgSlug, partyId } }) =>
    Promise.all(
      Object.values(queries(orgSlug, partyId)).map((options) => queryClient.ensureQueryData(options as never)),
    ),
  errorComponent: RouteError,
  component: PartyPage,
});

type Profile = Awaited<ReturnType<AppRouterClient["directory"]["getPartyProfile"]>>;
type Statement = Awaited<ReturnType<AppRouterClient["bookkeeping"]["partyStatement"]>>;

/** What an open item is, in words: the books know it by the account it sits on. */
const RECEIVABLE_KIND: Record<string, () => string> = { "1210": m.dir_receivable_commercial };
const PAYABLE_KIND: Record<string, () => string> = {
  "2010": m.dir_payable_instructor,
  "2020": m.dir_payable_supplier,
  "2040": m.dir_payable_federation,
};

function PartyPage() {
  const { orgSlug, partyId } = Route.useParams();
  const { tab = "statement" } = Route.useSearch();
  const { role } = Route.useRouteContext().organization;
  const options = queries(orgSlug, partyId);
  const { data: profile } = useSuspenseQuery(options.profile);
  const { data: statement } = useSuspenseQuery(options.statement);
  // Mirrors the server policy (packages/core/src/rbac.ts); the server still enforces it.
  const officer = role === "owner" || role === "admin";
  const tabs = [
    ["statement", m.dir_profile_statement()],
    ["details", m.dir_profile_details()],
    ["cards", m.dir_profile_cards()],
    ...(officer && profile.kind === "person" ? [["access", m.dir_profile_access()] as const] : []),
  ] as const;

  return (
    <>
      <header className="grid gap-2">
        <h1 className="font-semibold text-2xl tracking-tight">{profile.displayName}</h1>
        <p className="flex flex-wrap items-center gap-1 text-muted-foreground text-sm">
          {profile.kind === "person" ? m.dir_kind_person() : m.dir_kind_organization()}
          {profile.tags.map((tag) => (
            <Badge key={tag} variant="outline">
              {tagLabel(tag)}
            </Badge>
          ))}
          {!profile.active && <Badge variant="secondary">{m.dir_archived()}</Badge>}
        </p>
      </header>

      {officer && <QuickActions orgSlug={orgSlug} partyId={partyId} profile={profile} statement={statement} />}

      <LinkTabs
        label={profile.displayName}
        value={tab}
        tabs={tabs.map(
          ([key, label]) =>
            [
              key,
              label,
              <Link
                key={key}
                to="/org/$orgSlug/directory/$partyId"
                params={{ orgSlug, partyId }}
                search={{ tab: key }}
              />,
            ] as const,
        )}
      >
        {tab === "statement" && (
          <StatementTab key={statement.party.id} orgSlug={orgSlug} statement={statement} officer={officer} />
        )}
        {tab === "details" && <DetailsTab orgSlug={orgSlug} profile={profile} officer={officer} />}
        {tab === "cards" && <CardsTab orgSlug={orgSlug} profile={profile} officer={officer} />}
        {tab === "access" && officer && (
          <>
            <AccessTab orgSlug={orgSlug} profile={profile} canGrantOwner={role === "owner"} />
            <GrantsCard orgSlug={orgSlug} profile={profile} />
          </>
        )}
      </LinkTabs>
    </>
  );
}

/** The forms this party most often needs, opened with them already chosen. */
function QuickActions({
  orgSlug,
  partyId,
  profile,
  statement,
}: {
  orgSlug: string;
  partyId: string;
  profile: Profile;
  statement: Statement;
}) {
  const recipes = [
    statement.summary.receivableDueCents > 0 || profile.kind === "person" ? "member_payment" : null,
    profile.tags.includes("instructor") ? "instructor_payment" : null,
    profile.tags.includes("supplier") ? "supplier_payment" : null,
    profile.tags.includes("supplier") && statement.summary.payableDueCents > 0 ? "supplier_reduction" : null,
    profile.kind === "person" ? "membership" : null,
    profile.tags.includes("customer") || profile.kind === "organization" ? "commercial_sale" : null,
  ].filter((recipe): recipe is string => recipe !== null);
  return (
    <div className="flex flex-wrap gap-2">
      {recipes.map((recipeId, index) => (
        <Link
          key={recipeId}
          to="/org/$orgSlug/bookkeeping/new/$recipeId"
          params={{ orgSlug, recipeId }}
          search={{ party: partyId }}
          className={buttonVariants({ variant: index === 0 ? "default" : "outline" })}
        >
          {recipeTitle(recipeId)}
        </Link>
      ))}
    </div>
  );
}

/** A line of a list: what it is, a note under it, and a figure or a date against the end. */
function Line({ title, note, children }: { title: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <li>
      <Item variant="outline">
        <ItemContent>
          <ItemTitle className={row}>{title}</ItemTitle>
          {note && <ItemDescription>{note}</ItemDescription>}
        </ItemContent>
        {children && <ItemActions className="text-sm">{children}</ItemActions>}
      </Item>
    </li>
  );
}
const lines = "grid gap-2";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3">
      <h2 className="font-medium">{title}</h2>
      {children}
    </section>
  );
}

function StatementTab({ orgSlug, statement, officer }: { orgSlug: string; statement: Statement; officer: boolean }) {
  const refresh = useRefreshBooks();
  const { data: history } = useSuspenseQuery(queries(orgSlug, statement.party.id).history);
  const [extra, setExtra] = useState<typeof history>([]);
  const [hasMore, setHasMore] = useState(history.length === 30);
  const [loadingMore, setLoadingMore] = useState(false);
  const items = [...history, ...extra];
  const loadMore = async () => {
    const last = items.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const page = await client.bookkeeping.listOperations({
        orgSlug,
        partyId: statement.party.id,
        limit: 30,
        cursor: `${last.occurredOn}~${last.id}`,
      });
      setExtra((cur) => [...cur, ...page]);
      setHasMore(page.length === 30);
    } catch (error) {
      showError(error);
    } finally {
      setLoadingMore(false);
    }
  };
  const { summary, receivables, payables, instructor } = statement;
  const credit = receivables.unallocatedCreditCents;
  // One key until it goes through: tapping again after a lost answer finds the credit applied.
  const creditKey = useRef(crypto.randomUUID());
  // Credit already on the books goes onto the oldest charges first: no money moves.
  const applyCredit = useMutation({
    mutationFn: () =>
      client.bookkeeping.applyCredit({
        orgSlug,
        partyId: statement.party.id,
        allocations: allocateInOrder(
          receivables.openItems.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
          credit,
        ),
        idempotencyKey: creditKey.current,
      }),
    onError: showError,
    onSuccess: async () => {
      creditKey.current = crypto.randomUUID();
      await refresh();
      toast.success(m.bk_credit_applied());
    },
  });

  return (
    <>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Figure
          label={m.dir_col_owes_us()}
          value={formatCents(summary.receivableDueCents)}
          due={summary.receivableDueCents > 0}
        />
        <Figure label={m.dir_col_we_owe()} value={formatCents(summary.payableDueCents)} />
        <Figure
          label={m.dir_col_net()}
          value={formatCents(summary.netPositionCents)}
          due={summary.netPositionCents > 0}
        />
        {summary.depositsHeldCents > 0 && (
          <Figure label={m.dir_deposits()} value={formatCents(summary.depositsHeldCents)} />
        )}
      </div>

      {receivables.openItems.length > 0 && (
        <Section title={m.dir_open_receivables()}>
          <ItemList items={receivables.openItems} kinds={RECEIVABLE_KIND} />
          {credit > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">{m.bk_credit_available({ amount: formatCents(credit) })}</p>
              {officer && (
                <Button variant="outline" disabled={applyCredit.isPending} onClick={() => applyCredit.mutate()}>
                  {m.bk_apply_credit()}
                </Button>
              )}
            </div>
          )}
        </Section>
      )}

      {payables.openItems.length > 0 && (
        <Section title={m.dir_open_payables()}>
          <ItemList items={payables.openItems} kinds={PAYABLE_KIND} />
        </Section>
      )}

      {instructor && (
        <Section title={m.bk_reimbursements()}>
          <InstructorCard instructor={instructor} />
        </Section>
      )}

      {statement.deposits.length > 0 && (
        <Section title={m.dir_deposits()}>
          <ul className={lines}>
            {statement.deposits.map((deposit) => (
              <Line key={deposit.boatId ?? "none"} title={deposit.boatName ?? "—"}>
                <span className="tabular-nums">{formatCents(deposit.heldCents)}</span>
              </Line>
            ))}
          </ul>
        </Section>
      )}

      <Section title={m.bk_history()}>
        <OperationList orgSlug={orgSlug} operations={items} empty={m.bk_recent_empty()} />
        {hasMore && (
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {m.books_more()}
          </Button>
        )}
      </Section>
    </>
  );
}

function ItemList({
  items,
  kinds,
}: {
  items: Statement["receivables"]["openItems"];
  kinds: Record<string, () => string>;
}) {
  return (
    <ul className={lines}>
      {items.map((item) => (
        <li key={item.id}>
          <Item variant="outline" className="text-sm">
            <OpenItemLine item={item} />
            {(kinds[item.controlAccountCode] || item.dueDate) && (
              <span className="flex basis-full flex-wrap items-center gap-1">
                {kinds[item.controlAccountCode] && (
                  <Badge variant="outline">{kinds[item.controlAccountCode]?.()}</Badge>
                )}
                {item.dueDate && (
                  <span className="text-muted-foreground text-xs">
                    {m.dir_due_on({ date: formatDay(item.dueDate) })}
                  </span>
                )}
              </span>
            )}
          </Item>
        </li>
      ))}
    </ul>
  );
}

function DetailsTab({ orgSlug, profile, officer }: { orgSlug: string; profile: Profile; officer: boolean }) {
  const refresh = useRefreshBooks();
  const rolesId = useId();
  const [kind, setKind] = useState<"person" | "organization">(profile.kind);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [firstName, setFirstName] = useState(profile.firstName ?? "");
  const [lastName, setLastName] = useState(profile.lastName ?? "");
  const [birthDate, setBirthDate] = useState(profile.birthDate ?? "");
  const [birthPlace, setBirthPlace] = useState(profile.birthPlace ?? "");
  const [birthProvince, setBirthProvince] = useState(profile.birthProvince ?? "");
  const [tags, setTags] = useState<string[]>(() => profile.tags.filter((tag) => tag !== "member"));
  const [crmTagsText, setCrmTagsText] = useState(profile.crmTags.join(", "));
  const [notes, setNotes] = useState(profile.notes ?? "");
  const [emails, setEmails] = useState<ContactDraft[]>(() => profile.contacts.filter((c) => c.channel === "email"));
  const [phones, setPhones] = useState<ContactDraft[]>(() => profile.contacts.filter((c) => c.channel === "phone"));
  const [addresses, setAddresses] = useState<AddressDraft[]>(() =>
    profile.addresses.map((a) => ({
      id: a.id,
      label: a.label,
      street: a.street,
      postalCode: a.postalCode ?? "",
      city: a.city,
      province: a.province ?? "",
      country: a.country,
      isPrimary: a.isPrimary,
    })),
  );
  const [identifiers, setIdentifiers] = useState<IdentifierDraft[]>(() =>
    profile.identifiers.map((i) => ({
      id: i.id,
      kind: i.kind,
      value: i.value,
      issuer: i.issuer ?? "",
      issuedOn: i.issuedOn ?? "",
      expiresOn: i.expiresOn ?? "",
      isPrimary: i.isPrimary,
    })),
  );
  const [consentValues, setConsentValues] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(profile.consents.map((c) => [c.purposeCode, c.granted])),
  );
  const consentMeta = Object.fromEntries(profile.consents.map((c) => [c.purposeCode, c]));

  const toggleArchive = async () => {
    try {
      await client.directory.updateParty({ orgSlug, id: profile.id, active: !profile.active });
      await refresh();
      toast.success(m.dir_saved());
    } catch (error) {
      showError(error);
    }
  };

  const saveAll = useMutation({
    mutationFn: () => {
      const nextTags = profile.tags.includes("member") ? [...tags, "member"] : tags;
      return client.directory.updateParty({
        orgSlug,
        id: profile.id,
        kind,
        ...(kind === "person"
          ? {
              firstName: firstName || null,
              lastName: lastName || null,
              birthDate: birthDate || null,
              birthPlace: birthPlace || null,
              birthProvince: birthProvince || null,
            }
          : { displayName }),
        tags: nextTags as (typeof PARTY_TAGS)[number][],
        crmTags: crmTagsText
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        notes,
        contacts: [...emails, ...phones].filter((c) => c.value.trim().length > 0),
        addresses: addresses.filter((a) => a.street.trim().length > 0 && a.city.trim().length > 0),
        identifiers: identifiers
          .filter((i) => i.value.trim().length > 0)
          .map((i) => ({
            ...i,
            issuer: i.issuer || null,
            issuedOn: i.issuedOn || null,
            expiresOn: i.expiresOn || null,
          })),
        consents: profile.consentPurposes.map((p) => ({
          purposeCode: p.code,
          granted: Boolean(consentValues[p.code]),
        })),
      });
    },
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });

  return (
    <form
      className="grid gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (officer) void saveAll.mutate();
      }}
    >
      <FieldGroup>
        <Chips
          label={m.dir_kind()}
          value={kind}
          disabled={!officer}
          options={[
            { value: "person", label: m.dir_kind_person() },
            { value: "organization", label: m.dir_kind_organization() },
          ]}
          onChange={(next) => setKind(next === "organization" ? "organization" : "person")}
        />

        {kind === "person" ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldRow>
                <FieldLabel htmlFor="p-first-name">{m.crm_first_name()}</FieldLabel>
                <Input
                  id="p-first-name"
                  disabled={!officer}
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              </FieldRow>
              <FieldRow>
                <FieldLabel htmlFor="p-last-name">{m.crm_last_name()}</FieldLabel>
                <Input
                  id="p-last-name"
                  disabled={!officer}
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                />
              </FieldRow>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <FieldRow>
                <FieldLabel htmlFor="p-birth-date">{m.crm_birth_date()}</FieldLabel>
                <Input
                  id="p-birth-date"
                  type="date"
                  disabled={!officer}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
              </FieldRow>
              <FieldRow>
                <FieldLabel htmlFor="p-birth-place">{m.crm_birth_place()}</FieldLabel>
                <Input
                  id="p-birth-place"
                  disabled={!officer}
                  value={birthPlace}
                  onChange={(e) => setBirthPlace(e.target.value)}
                />
              </FieldRow>
              <FieldRow>
                <FieldLabel htmlFor="p-birth-province">{m.crm_birth_province()}</FieldLabel>
                <Input
                  id="p-birth-province"
                  disabled={!officer}
                  value={birthProvince}
                  onChange={(e) => setBirthProvince(e.target.value)}
                />
              </FieldRow>
            </div>
          </>
        ) : (
          <FieldRow>
            <FieldLabel htmlFor="p-company-name">{m.dir_company_name()}</FieldLabel>
            <Input
              id="p-company-name"
              disabled={!officer}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </FieldRow>
        )}

        <FieldRow>
          <FieldLabel id={rolesId}>{m.dir_roles()}</FieldLabel>
          <ToggleGroup
            multiple
            aria-labelledby={rolesId}
            variant="outline"
            className="w-full flex-wrap"
            disabled={!officer}
            value={tags}
            onValueChange={setTags}
          >
            {PARTY_TAGS.filter((tag) => tag !== "member").map((tag) => (
              <ToggleGroupItem key={tag} value={tag}>
                {tagLabel(tag)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldRow>

        <FieldRow>
          <FieldLabel htmlFor="p-crm-tags">{m.crm_tags_label()}</FieldLabel>
          <Input
            id="p-crm-tags"
            disabled={!officer}
            placeholder={m.crm_tags_placeholder()}
            value={crmTagsText}
            onChange={(e) => setCrmTagsText(e.target.value)}
          />
        </FieldRow>

        <FieldRow>
          <FieldLabel htmlFor="p-notes">{m.dir_notes()}</FieldLabel>
          <Textarea
            id="p-notes"
            rows={3}
            disabled={!officer}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </FieldRow>
      </FieldGroup>

      <IdentifiersEditor items={identifiers} onChange={setIdentifiers} disabled={!officer} />
      <LoginEmailNotice email={profile.loginEmail} />
      <ContactsEditor channel="email" items={emails} onChange={setEmails} disabled={!officer} />
      <ContactsEditor channel="phone" items={phones} onChange={setPhones} disabled={!officer} />
      <AddressesEditor items={addresses} onChange={setAddresses} disabled={!officer} />
      <ConsentsEditor
        purposes={profile.consentPurposes}
        values={consentValues}
        meta={consentMeta}
        onChange={setConsentValues}
        disabled={!officer}
      />

      {officer && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={saveAll.isPending}>
            {m.dir_save()}
          </Button>
          <Button type="button" variant="ghost" onClick={() => void toggleArchive()}>
            {profile.active ? <Archive aria-hidden /> : <ArchiveRestore aria-hidden />}
            {profile.active ? m.dir_archive() : m.dir_unarchive()}
          </Button>
        </div>
      )}
    </form>
  );
}

function CardsTab({ orgSlug, profile, officer }: { orgSlug: string; profile: Profile; officer: boolean }) {
  const refresh = useRefreshBooks();
  const cardName = useCardName(orgSlug);
  const [guardianName, setGuardianName] = useState(profile.memberRecord?.guardianName ?? "");
  const [initiative, setInitiative] = useState(profile.memberRecord?.initiative ?? "");
  const [privacyVersion, setPrivacyVersion] = useState(profile.memberRecord?.privacyNoticeVersion ?? "");
  const saveMemberRecord = useMutation({
    mutationFn: () =>
      client.directory.updateParty({
        orgSlug,
        id: profile.id,
        memberRecord: {
          guardianName: guardianName || null,
          initiative: initiative || null,
          privacyNoticeVersion: privacyVersion || null,
        },
      }),
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });
  return (
    <>
      <Section title={m.crm_member_record_title()}>
        <div className="grid gap-3">
          {profile.memberRecord?.statuteAcceptedAt && (
            <p className="text-muted-foreground text-sm">
              {m.crm_statute_accepted()}:{" "}
              {formatDay(new Date(profile.memberRecord.statuteAcceptedAt).toISOString().slice(0, 10))}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <FieldRow>
              <FieldLabel>{m.crm_guardian_name()}</FieldLabel>
              <Input disabled={!officer} value={guardianName} onChange={(e) => setGuardianName(e.target.value)} />
            </FieldRow>
            <FieldRow>
              <FieldLabel>{m.crm_initiative()}</FieldLabel>
              <Input disabled={!officer} value={initiative} onChange={(e) => setInitiative(e.target.value)} />
            </FieldRow>
            <FieldRow>
              <FieldLabel>{m.crm_privacy_version()}</FieldLabel>
              <Input disabled={!officer} value={privacyVersion} onChange={(e) => setPrivacyVersion(e.target.value)} />
            </FieldRow>
          </div>
          {officer && (
            <Button
              variant="outline"
              size="sm"
              className="justify-self-start"
              disabled={saveMemberRecord.isPending}
              onClick={() => void saveMemberRecord.mutate()}
            >
              {m.dir_save()}
            </Button>
          )}
        </div>
      </Section>
      <Section title={m.dir_memberships()}>
        {profile.memberships.length === 0 ? (
          <Nothing>{m.dir_none()}</Nothing>
        ) : (
          <ul className={lines}>
            {profile.memberships.map((card) => (
              <Line
                key={card.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{m.dir_card({ card: cardName(card.cardType), year: card.seasonYear })}</span>
                    <Badge variant={card.status === "active" ? "secondary" : "outline"}>
                      {card.status === "active" ? m.mem_status_active() : m.mem_status_pending_payment()}
                    </Badge>
                    {card.federationStatus !== "not_applicable" && (
                      <Badge variant="outline">
                        {card.federationStatus === "issued" && card.externalCardNumber
                          ? card.externalCardNumber
                          : m.mem_status_to_issue()}
                      </Badge>
                    )}
                  </span>
                }
              >
                <span className="text-muted-foreground">
                  {formatDay(card.validFrom)} – {formatDay(card.validTo)}
                </span>
              </Line>
            ))}
          </ul>
        )}
      </Section>
      <Section title={m.portal_tab_certs()}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={profile.medicalCert.valid ? "secondary" : "outline"}>
            {profile.medicalCert.status === "valid"
              ? m.med_status_valid()
              : profile.medicalCert.status === "expiring_soon"
                ? m.med_status_expiring_soon()
                : profile.medicalCert.status === "pending_review"
                  ? m.med_status_pending_review()
                  : profile.medicalCert.status === "expired"
                    ? m.med_status_expired()
                    : profile.medicalCert.status === "rejected"
                      ? m.med_status_rejected()
                      : m.med_status_missing()}
          </Badge>
          {profile.medicalCert.expiresOn && (
            <span className="text-muted-foreground text-sm">
              {m.med_expires_on()}: {formatDay(profile.medicalCert.expiresOn)}
            </span>
          )}
        </div>
      </Section>
      <Section title={m.crs_title()}>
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
                    {enrollment.track && <Badge variant="outline">{optionLabel(enrollment.track)}</Badge>}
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
    </>
  );
}

const grantSchema = z.object({ email: z.email() });

/** Who else acts for this person in the personal area: a parent for their child. */
function GrantsCard({ orgSlug, profile }: { orgSlug: string; profile: Profile }) {
  const refresh = useRefreshBooks();
  const input = { orgSlug, id: profile.id };
  const act = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: { onChange: grantSchema },
    onSubmit: ({ value: { email }, formApi }) =>
      act
        .mutateAsync(() => client.directory.grantAccess({ ...input, email }))
        .then(() => formApi.reset())
        // Already said by the mutation's `onError`.
        .catch(() => undefined),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.dir_grants_title()}</h2>
        </CardTitle>
        <CardDescription>{m.dir_grants_hint()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {profile.grants.length > 0 && (
          <ul className={lines}>
            {profile.grants.map((grant) => (
              <Line key={grant.email} title={grant.name ?? grant.email} note={grant.name ? grant.email : undefined}>
                {grant.status === "invited" && <Badge variant="outline">{m.dir_access_invited()}</Badge>}
                <Button
                  variant="ghost"
                  disabled={act.isPending}
                  aria-label={m.dir_grant_remove_label({ name: grant.name ?? grant.email })}
                  onClick={() => act.mutate(() => client.directory.revokeGrant({ ...input, email: grant.email }))}
                >
                  {m.dir_grant_remove()}
                </Button>
              </Line>
            ))}
          </ul>
        )}
        <form onSubmit={submit(form)} noValidate>
          <FieldGroup>
            <form.AppField name="email">
              {(field) => <field.TextField label={m.dir_grant_email()} type="email" autoComplete="off" />}
            </form.AppField>
            <form.AppForm>
              <form.SubmitButton>{m.dir_grant_add()}</form.SubmitButton>
            </form.AppForm>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

const inviteSchema = z.object({ email: z.email(), role: z.string() });

/** Who may sign in as this person, and with what role. An admin grants up to member, instructor and auditor. */
function AccessTab({ orgSlug, profile, canGrantOwner }: { orgSlug: string; profile: Profile; canGrantOwner: boolean }) {
  const refresh = useRefreshBooks();
  const roles = canGrantOwner
    ? ["member", "instructor", "auditor", "admin", "owner"]
    : ["member", "instructor", "auditor"];
  const roleOptions = roles.map((value) => ({ value, label: roleLabel(value) }));
  const [revoking, setRevoking] = useState(false);
  const input = { orgSlug, id: profile.id };
  const act = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
    onError: showError,
    onSuccess: async () => {
      setRevoking(false);
      await refresh();
      toast.success(m.dir_saved());
    },
  });
  const { access } = profile;
  const staffRole = (value: string) => value as "owner" | "admin" | "instructor" | "auditor" | "member";
  // One form, two ways to send it: invite the address, or link the account that already has it.
  const invite = useAppForm({
    defaultValues: { email: profile.email ?? "", role: "member" },
    validators: { onChange: inviteSchema },
    onSubmitMeta: { link: false },
    onSubmit: ({ value: { email, role }, meta }) =>
      act
        .mutateAsync(() =>
          meta.link
            ? client.directory.linkExistingUser({ ...input, email })
            : client.directory.inviteStaff({ ...input, email, role: staffRole(role) }),
        )
        // Already said by the mutation's `onError`.
        .catch(() => undefined),
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{m.dir_profile_access()}</h2>
          </CardTitle>
          <CardDescription className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{accessLabel(access)}</span>
            {access.status === "invited" && (
              <span>
                {m.dir_invited_as({
                  email: access.email,
                  role: roleLabel(access.role),
                  date: formatDay(access.expiresAt.slice(0, 10)),
                })}
              </span>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {access.status === "none" && (
            <form onSubmit={submit(invite)} noValidate>
              <FieldGroup>
                <invite.AppField name="email">
                  {(field) => <field.TextField label={m.email_label()} type="email" />}
                </invite.AppField>
                <invite.AppField name="role">
                  {(field) => (
                    <Chips
                      label={m.role_label()}
                      options={roleOptions}
                      value={field.state.value}
                      onChange={field.handleChange}
                    />
                  )}
                </invite.AppField>
                <div className="flex flex-wrap gap-2">
                  <invite.AppForm>
                    <invite.SubmitButton>{m.dir_invite()}</invite.SubmitButton>
                  </invite.AppForm>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={act.isPending}
                    onClick={() => void invite.handleSubmit({ link: true })}
                  >
                    {m.dir_link_user()}
                  </Button>
                </div>
                <FieldDescription>{m.dir_invite_hint()}</FieldDescription>
              </FieldGroup>
            </form>
          )}

          {access.status === "invited" && (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={act.isPending}
                onClick={() => act.mutate(() => client.directory.resendStaffInvite(input))}
              >
                {m.dir_invite_resend()}
              </Button>
              <Button
                variant="ghost"
                disabled={act.isPending}
                onClick={() => act.mutate(() => client.directory.cancelStaffInvite(input))}
              >
                {m.dir_invite_cancel()}
              </Button>
            </div>
          )}

          {/* An admin manages member and auditor access only: an owner's or admin's is left alone. */}
          {access.status === "active" && (canGrantOwner || roles.includes(access.role)) && (
            <>
              <Chips
                label={m.role_label()}
                options={roleOptions}
                value={access.role}
                onChange={(next) =>
                  next !== access.role &&
                  act.mutate(() => client.directory.updateStaffRole({ ...input, role: staffRole(next) }))
                }
              />
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" onClick={() => setRevoking(true)}>
                  {m.dir_revoke()}
                </Button>
                <Button
                  variant="ghost"
                  disabled={act.isPending}
                  onClick={() => act.mutate(() => client.directory.unlinkUser(input))}
                >
                  {m.dir_unlink_user()}
                </Button>
              </div>
              <FieldDescription>{m.dir_unlink_hint()}</FieldDescription>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={revoking} onOpenChange={setRevoking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.dir_revoke_title({ name: profile.displayName })}</DialogTitle>
            <DialogDescription>{m.dir_revoke_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevoking(false)}>
              {m.cancel()}
            </Button>
            <Button
              variant="destructive"
              disabled={act.isPending}
              onClick={() => act.mutate(() => client.directory.revokeStaffAccess(input))}
            >
              {m.dir_revoke()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
