import { coversSeason } from "@capp/core";
import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Checkbox } from "@capp/ui/components/checkbox";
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
import { Field, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@capp/ui/components/item";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, ChevronDown, ChevronRight, CircleAlert, Clock, Inbox, RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Nothing, PageHeader, showError, today } from "~/components/bookkeeping.tsx";
import { InstructorCard } from "~/components/directory.tsx";
import { Dock, hubQueries, Recent } from "~/components/hub.tsx";
import { cardDisplayName, medStatusBadgeVariant, medStatusLabel, useIdempotencyKey } from "~/components/membership.tsx";
import { useOpenPerson, usePersonal } from "~/components/personal.tsx";
import { isWorkHome } from "~/lib/areas.ts";
import { client, orpc } from "~/lib/orpc.ts";

// Home: for an instructor the outing to log comes first, since they open it at the dock; then what
// the open person has to do, and their cards.

const INSTRUCTOR_DOCK = ["outing", "boat_rental"];
const instructorQueries = (orgSlug: string) => ({
  ...hubQueries(orgSlug, "instructor"),
  drafts: orpc.bookkeeping.listOperations.queryOptions({ input: { orgSlug, status: "draft" } }),
});
const statementOptions = (orgSlug: string, partyId: string) =>
  orpc.bookkeeping.partyStatement.queryOptions({ input: { orgSlug, partyId } });

export const Route = createFileRoute("/org/$orgSlug/me/")({
  loaderDeps: ({ search }) => ({ person: search.person }),
  loader: ({ context: { queryClient, organization }, params: { orgSlug }, deps }) => {
    const { people, role } = organization;
    const person = people.find(({ id }) => id === deps.person) ?? people[0];
    if (!isWorkHome(role, people, person?.id)) return;
    return Promise.all(
      [
        ...Object.values(instructorQueries(orgSlug)),
        ...(person?.self ? [statementOptions(orgSlug, person.id)] : []),
      ].map((options) => queryClient.ensureQueryData(options as never)),
    );
  },
  component: Home,
});

function Home() {
  const { orgSlug } = Route.useParams();
  const { me, organization } = Route.useRouteContext();
  const person = useOpenPerson();
  const working = isWorkHome(organization.role, organization.people, person?.id);
  return (
    <>
      <PageHeader title={person?.displayName ?? me.user.name} />
      {working && <Record orgSlug={orgSlug} />}
      {person ? (
        // An instructor's work stands between what they have to do and the cards they rarely look at.
        <Membership>
          {working && (
            <>
              {person.self && <Owed orgSlug={orgSlug} partyId={person.id} />}
              <Recent orgSlug={orgSlug} viewer="instructor" />
            </>
          )}
        </Membership>
      ) : working ? (
        <Recent orgSlug={orgSlug} viewer="instructor" />
      ) : (
        <Alert>
          <Clock aria-hidden />
          <AlertTitle>{m.portal_not_linked()}</AlertTitle>
          <AlertDescription>{m.portal_not_linked_hint()}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** What an instructor records, and what they sent that the secretary has not confirmed yet. */
function Record({ orgSlug }: { orgSlug: string }) {
  const options = instructorQueries(orgSlug);
  const { data: catalog } = useSuspenseQuery(options.catalog);
  const { data: drafts } = useSuspenseQuery(options.drafts);
  return (
    <>
      <Dock orgSlug={orgSlug} catalog={catalog} defaultDock={INSTRUCTOR_DOCK} />
      {drafts.length > 0 && (
        <Item variant="outline" size="sm" render={<Link to="/org/$orgSlug/bookkeeping/inbox" params={{ orgSlug }} />}>
          <ItemMedia variant="icon">
            <Inbox aria-hidden />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{m.bk_inbox_waiting({ count: drafts.length })}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <ChevronRight aria-hidden className="size-4" />
          </ItemActions>
        </Item>
      )}
    </>
  );
}

/** What the club owes an instructor. What they owe the club is among the things to do, as for anyone. */
function Owed({ orgSlug, partyId }: { orgSlug: string; partyId: string }) {
  const { data } = useSuspenseQuery(statementOptions(orgSlug, partyId));
  if (!data.instructor) return null;
  return (
    <section className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">{m.bk_my_situation()}</h2>
        <Link
          to="/org/$orgSlug/directory/$partyId"
          params={{ orgSlug, partyId }}
          className={buttonVariants({ variant: "ghost" })}
        >
          {m.bk_more_details()}
        </Link>
      </div>
      <InstructorCard instructor={data.instructor} />
    </section>
  );
}

type Todo = { text: string; label: string } & (
  | { to: "/org/$orgSlug/me/payments" | "/org/$orgSlug/me/certificates" }
  | { onClick: () => void }
);

type Dashboard = ReturnType<typeof usePersonal>["data"];

function CardList({
  cards,
  catalog,
  past,
}: {
  cards: Dashboard["cards"];
  catalog: Dashboard["cardCatalog"];
  past?: boolean;
}) {
  return (
    <ul className="grid gap-2">
      {cards.map((card) => (
        <li key={card.id}>
          <Item variant="outline">
            <ItemContent>
              <ItemTitle className="flex flex-wrap items-center gap-2">
                <span>
                  {cardDisplayName(card.cardType, catalog)} · {card.seasonYear}
                </span>
                {!past && (
                  <Badge variant={card.status === "active" ? "secondary" : "destructive"}>
                    {card.status === "active" ? m.mem_status_active() : m.mem_status_pending_payment()}
                  </Badge>
                )}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                {m.portal_card_valid_range({ from: formatDay(card.validFrom), to: formatDay(card.validTo) })}
                {!past && card.graceUntil > card.validTo
                  ? ` · ${m.portal_card_grace({ date: formatDay(card.graceUntil) })}`
                  : ""}
              </ItemDescription>
            </ItemContent>
            {card.federationStatus !== "not_applicable" && (
              <ItemActions>
                <Badge variant="outline">
                  {card.federationStatus === "issued" && card.externalCardNumber
                    ? card.externalCardNumber
                    : m.mem_status_to_issue()}
                </Badge>
              </ItemActions>
            )}
          </Item>
        </li>
      ))}
    </ul>
  );
}

function Membership({ children }: { children: ReactNode }) {
  const { orgSlug, partyId, data, refresh } = usePersonal();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [renewOpen, setRenewOpen] = useState(false);
  const link = { params: { orgSlug }, search };

  const owedCents = data.openItems.reduce((sum, item) => sum + item.openCents, 0);
  const cards = data.cards.filter((card) => card.status !== "voided");
  // A card past its last day keeps its status: what tells it apart is the date.
  const isPast = (card: (typeof cards)[number]) => card.status === "active" && card.graceUntil < today();
  const [current, past] = [cards.filter((card) => !isPast(card)), cards.filter(isPast)];
  const cert = data.medicalCertSummary;
  const certTodo = {
    missing: m.portal_todo_cert_missing(),
    rejected: m.portal_todo_cert_rejected(),
    expired: cert.expiresOn && m.portal_todo_cert_expired({ date: formatDay(cert.expiresOn) }),
    expiring_soon: cert.expiresOn && m.portal_todo_cert_expiring({ date: formatDay(cert.expiresOn) }),
  }[cert.status as string];
  const todos: Todo[] = [];
  if (!cards.some((card) => coversSeason(card, data.defaultSeasonYear))) {
    todos.push({
      text: m.portal_todo_renew({ year: String(data.defaultSeasonYear) }),
      label: m.portal_todo_renew_cta(),
      onClick: () => setRenewOpen(true),
    });
  }
  if (owedCents > 0) {
    todos.push({
      text: m.portal_todo_pay({ amount: formatCents(owedCents) }),
      label: m.portal_todo_pay_cta(),
      to: "/org/$orgSlug/me/payments",
    });
  }
  if (certTodo) {
    todos.push({ text: certTodo, label: m.portal_todo_cert_cta(), to: "/org/$orgSlug/me/certificates" });
  }
  const allSet = todos.length === 0 && cert.status === "valid" && current.some((card) => card.status === "active");

  return (
    <>
      {todos.length > 0 && (
        <section className="grid gap-3">
          <h2 className="font-medium">{m.portal_status_action_title()}</h2>
          <ul className="grid gap-2">
            {todos.map((todo) => (
              <li key={todo.text}>
                <Item variant="outline">
                  <ItemMedia variant="icon">
                    <CircleAlert aria-hidden />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{todo.text}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    {"to" in todo ? (
                      <Link to={todo.to} {...link} className={buttonVariants({ variant: "outline" })}>
                        {todo.label}
                      </Link>
                    ) : (
                      <Button variant="outline" onClick={todo.onClick}>
                        {todo.label}
                      </Button>
                    )}
                  </ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        </section>
      )}
      {cert.status === "pending_review" && (
        <Alert>
          <Clock aria-hidden />
          <AlertTitle>{m.portal_status_waiting_title()}</AlertTitle>
          <AlertDescription>{m.portal_todo_cert_pending()}</AlertDescription>
        </Alert>
      )}
      {allSet && (
        <Alert>
          <CheckCircle2 aria-hidden />
          <AlertTitle>{m.portal_status_ready_title()}</AlertTitle>
          <AlertDescription>{m.portal_status_ready_desc()}</AlertDescription>
        </Alert>
      )}

      {children}

      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">{m.portal_tab_overview()}</h2>
          <Button variant="ghost" onClick={() => setRenewOpen(true)}>
            <RefreshCw aria-hidden /> {m.portal_renew_cta()}
          </Button>
        </div>
        {current.length > 0 ? (
          <CardList cards={current} catalog={data.cardCatalog} />
        ) : (
          <Nothing>{m.portal_cards_empty()}</Nothing>
        )}
        {past.length > 0 && (
          <Collapsible className="grid gap-2">
            <CollapsibleTrigger render={<Button variant="ghost" className="justify-self-start" />}>
              {m.portal_cards_past({ count: past.length })}
              <ChevronDown className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <CardList cards={past} catalog={data.cardCatalog} past />
            </CollapsibleContent>
          </Collapsible>
        )}
      </section>

      <section className="grid gap-2">
        {/* Always here, whether or not something is due: the receipts and the certificates sent. */}
        <Item variant="outline" render={<Link to="/org/$orgSlug/me/certificates" {...link} />}>
          <ItemContent>
            <ItemTitle className="flex flex-wrap items-center gap-2">
              <span>{m.portal_tab_certs()}</span>
              <Badge variant={medStatusBadgeVariant(cert.status)}>{medStatusLabel(cert.status)}</Badge>
            </ItemTitle>
            {cert.expiresOn && (
              <ItemDescription>
                {m.med_expires_on()}: {formatDay(cert.expiresOn)}
              </ItemDescription>
            )}
          </ItemContent>
          <ItemActions>
            <ChevronRight aria-hidden className="size-4" />
          </ItemActions>
        </Item>
        <Item variant="outline" render={<Link to="/org/$orgSlug/me/payments" {...link} />}>
          <ItemContent>
            <ItemTitle>{m.portal_tab_payments()}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <ChevronRight aria-hidden className="size-4" />
          </ItemActions>
        </Item>
      </section>

      <RenewDialog
        open={renewOpen}
        onOpenChange={setRenewOpen}
        orgSlug={orgSlug}
        partyId={partyId}
        seasonYear={data.defaultSeasonYear}
        cardCatalog={data.cardCatalog}
        heldCards={data.cards}
        onDone={async () => {
          await refresh();
          await navigate({ to: "/org/$orgSlug/me/payments", ...link });
        }}
      />
    </>
  );
}

function RenewDialog({
  open,
  onOpenChange,
  orgSlug,
  partyId,
  seasonYear: defaultYear,
  cardCatalog,
  heldCards,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgSlug: string;
  partyId: string;
  seasonYear: number;
  cardCatalog: {
    code: string;
    name: string;
    description: string | null;
    isBase: boolean;
    requiresMedicalCert: boolean;
    requestable: boolean;
    priceCents: number | null;
    alreadyHeld: boolean;
    suggestedSeasonYear: number;
  }[];
  heldCards: { seasonYear: number; cardType: string; status: string; validTo: string }[];
  onDone: () => Promise<unknown>;
}) {
  const idempotency = useIdempotencyKey();
  const heldFor = (year: number) =>
    heldCards
      .filter((c) => coversSeason(c, year) && (c.status === "active" || c.status === "pending_payment"))
      .map((c) => c.cardType);
  const [seasonYear, setSeasonYear] = useState(defaultYear);
  const heldForYear = heldFor(seasonYear);
  const available = cardCatalog.filter((c) => (c.isBase || c.requestable) && !heldForYear.includes(c.code));
  const baseCard = cardCatalog.find((c) => c.isBase);
  const baseHeldForYear = Boolean(baseCard && heldForYear.includes(baseCard.code));
  const defaultSelectedFor = (year: number) => {
    const held = heldFor(year);
    return cardCatalog.filter((c) => c.isBase && !held.includes(c.code)).map((c) => c.code);
  };
  const [selected, setSelected] = useState<string[]>(() => defaultSelectedFor(defaultYear));

  const changeSeasonYear = (nextYear: number) => {
    setSeasonYear(nextYear);
    setSelected(defaultSelectedFor(nextYear));
    idempotency.rotate();
  };

  const totalCents = selected.reduce(
    (sum, code) => sum + (cardCatalog.find((c) => c.code === code)?.priceCents ?? 0),
    0,
  );

  const renew = useMutation({
    mutationFn: () =>
      client.portal.renewMembership({
        orgSlug,
        partyId,
        seasonYear,
        cards: selected,
        idempotencyKey: idempotency.get(),
      }),
    onError: showError,
    onSuccess: async (res) => {
      idempotency.rotate();
      await onDone();
      onOpenChange(false);
      toast.success(m.portal_renew_created({ amount: formatCents(res.totalDueCents) }));
    },
  });

  const toggle = (code: string) => {
    setSelected((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]));
    idempotency.rotate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{m.portal_renew_cta()}</DialogTitle>
          <DialogDescription>{m.portal_renew_description({ year: String(seasonYear) })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field>
            <FieldLabel htmlFor="renew-year">{m.portal_renew_year_label()}</FieldLabel>
            <Input
              id="renew-year"
              type="number"
              min={2000}
              max={new Date().getFullYear() + 1}
              inputMode="numeric"
              value={seasonYear}
              onChange={(e) => changeSeasonYear(Number(e.target.value) || defaultYear)}
            />
          </Field>
          {available.length === 0 ? (
            <Nothing>{m.portal_renew_none_available({ year: String(seasonYear) })}</Nothing>
          ) : (
            <div className="grid gap-2">
              {available.map((card) => {
                const lockedBase = card.isBase && !baseHeldForYear;
                return (
                  <label
                    key={card.code}
                    htmlFor={`renew-card-${card.code}`}
                    className="flex min-h-11 items-start justify-between gap-3 rounded-lg border p-3 text-sm"
                  >
                    <span className="flex items-start gap-2.5">
                      <Checkbox
                        id={`renew-card-${card.code}`}
                        checked={selected.includes(card.code)}
                        disabled={lockedBase}
                        onCheckedChange={() => toggle(card.code)}
                      />
                      <span className="grid gap-0.5">
                        <span className="font-medium">{card.name}</span>
                        {card.description && <span className="text-muted-foreground text-xs">{card.description}</span>}
                        {card.suggestedSeasonYear !== seasonYear && (
                          <span className="text-muted-foreground text-xs">
                            {m.portal_card_suggested_year({ year: String(card.suggestedSeasonYear) })}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">
                      {card.priceCents !== null ? formatCents(card.priceCents) : "—"}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          <div className="flex items-center justify-between font-semibold tabular-nums">
            <span>{m.join_total()}</span>
            <span>{formatCents(totalCents)}</span>
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
            <Button disabled={selected.length === 0 || renew.isPending} onClick={() => void renew.mutate()}>
              {m.portal_renew_confirm()}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
