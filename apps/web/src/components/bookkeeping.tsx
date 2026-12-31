import type { AppRouterClient } from "@capp/api";
import { formatCents, formatDay, summarizeOperation } from "@capp/i18n/bookkeeping";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Alert, AlertTitle } from "@capp/ui/components/alert";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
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
import { Empty, EmptyDescription, EmptyHeader } from "@capp/ui/components/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { cn } from "@capp/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, ChevronDown, CircleAlert, Pencil, SlidersHorizontal, Trash2, UserPlus } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { parseEuros } from "~/lib/money.ts";
import { client, orpc } from "~/lib/orpc.ts";

// Bookkeeping is used on a phone, on a dock: nothing here speaks of accounts, debits or credits.

export type Operation = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getOperation"]>>;
export type OpenItem = Awaited<ReturnType<AppRouterClient["bookkeeping"]["openItems"]>>[number];

/** A sentence as the title of a list row: read on a phone, so larger than the compact style's and never cut short. */
export const row = "line-clamp-none font-normal text-sm";

/** Today as a business date in the given IANA time zone (defaulting to Europe/Rome). */
export const today = (timeZone = "Europe/Rome") => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
export const thisYear = (timeZone = "Europe/Rome") => Number(today(timeZone).slice(0, 4));

/** After anything is recorded, every balance and list on screen may have changed. */
export function useRefreshBooks() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.bookkeeping.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.directory.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.fleet.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.courses.key() }),
    ]);
}

export const showError = (error: unknown) => void toast.error(translateDomainError(error));

/** Recorded, but worth a second look: warnings never block. */
export const warningMessage = (warning: string) =>
  warning === "INSTRUCTOR_MONTHLY_CAP_EXCEEDED"
    ? m.bk_warning_instructor_cap()
    : warning === "MEMBERSHIP_NOT_ACTIVE"
      ? m.bk_warning_membership_not_active()
      : warning === "ALREADY_ENROLLED"
        ? m.bk_warning_already_enrolled()
        : warning;

export const showWarnings = (warnings: string[]) => {
  for (const warning of warnings) toast.warning(warningMessage(warning));
};

/** The way out of a form, beside its button: back to the inbox for a draft being corrected, to the hub otherwise. */
export function CancelLink({ orgSlug, draft }: { orgSlug: string; draft: boolean }) {
  return (
    <Link
      to={draft ? "/org/$orgSlug/bookkeeping/inbox" : "/org/$orgSlug/bookkeeping"}
      params={{ orgSlug }}
      className={buttonVariants({ variant: "outline", size: "lg" })}
    >
      {m.cancel()}
    </Link>
  );
}

/** A page's title and its actions. The way back to the section is the breadcrumb above it. */
export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 print:hidden">
      <div>
        <h1 className="font-semibold text-2xl tracking-tight">{title}</h1>
        {description && <p className="text-muted-foreground text-sm">{description}</p>}
      </div>
      {children}
    </header>
  );
}

/** The figure a card is about: larger once its card (a `@container/card`) has the room. */
export const figure = "font-semibold text-2xl tabular-nums @[250px]/card:text-3xl";

/** One figure and what it is: the section cards of shadcn's dashboard-01. A `link` makes the whole card its target. */
export function Figure({
  label,
  value,
  due,
  badge,
  link,
}: {
  label: string;
  value: string;
  /** Money still to come in: shown as something to act on. */
  due?: boolean;
  badge?: ReactNode;
  link?: ReactNode;
}) {
  return (
    <Card className={cn("@container/card relative", link && "hover:bg-accent")}>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className={cn(figure, due && "text-destructive")}>{value}</CardTitle>
        {badge && <CardAction>{badge}</CardAction>}
      </CardHeader>
      {link}
    </Card>
  );
}

/** Said where a list or a report has nothing in it. */
export function Nothing({ children }: { children: ReactNode }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

type Option = { value: string; label: string; hint?: string | undefined };

/** A chip whose label can be a sentence (a price's name): it wraps instead of running off a phone screen. */
export const chip = "h-auto min-h-7 max-w-full whitespace-normal py-1 text-start";

// Base UI swaps an empty toggle value for a generated id, so an option with value "" needs a stand-in.
const EMPTY = "(empty)";

/** One tap instead of a dropdown, for the short lists (boats, payment methods, card types). */
export function Chips({
  label,
  options,
  value,
  onChange,
  invalid,
  disabled,
}: {
  label: string;
  options: Option[];
  value: string | undefined;
  onChange: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean | undefined;
}) {
  const id = useId();
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel id={id}>{label}</FieldLabel>
      <ToggleGroup
        aria-labelledby={id}
        variant="outline"
        className="w-full flex-wrap"
        disabled={disabled}
        value={value === undefined ? [] : [value || EMPTY]}
        // Tapping the chosen one again reports it again: the caller decides whether that clears it.
        onValueChange={([next = value]) => next !== undefined && onChange(next === EMPTY ? "" : next)}
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value || EMPTY}
            className={chip}
            aria-invalid={invalid || undefined}
          >
            {option.label}
            {option.hint && <span className="font-normal text-muted-foreground">{option.hint}</span>}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}

/** Chips while they fit on a phone screen, a native select beyond that. */
export function Choice(props: Parameters<typeof Chips>[0]) {
  const id = useId();
  if (props.options.length <= 6) return <Chips {...props} />;
  return (
    <Field data-invalid={props.invalid || undefined}>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <NativeSelect
        id={id}
        value={props.value ?? ""}
        aria-invalid={props.invalid || undefined}
        onChange={(event) => props.onChange(event.target.value)}
        className="w-full"
      >
        <NativeSelectOption value="" disabled>
          {m.bk_choose()}
        </NativeSelectOption>
        {props.options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.hint ? `${option.label} · ${option.hint}` : option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}

/**
 * The filters few people need stay folded, so a list opens on its rows and not on its controls.
 * Folded they still say how many are set, and a page opened with one set (a link, a bookmark)
 * opens them.
 */
export function MoreFilters({ active, children }: { active: number; children: ReactNode }) {
  return (
    <Collapsible defaultOpen={active > 0} className="col-span-full grid gap-4">
      <CollapsibleTrigger render={<Button type="button" variant="outline" className="justify-self-start" />}>
        <SlidersHorizontal aria-hidden /> {m.filters_more()}
        {active > 0 && <Badge variant="secondary">{active}</Badge>}
        <ChevronDown className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** A labelled input that is not a field of a form (a filter), or whose value is not text (a year). */
export function TextInput({ label, ...props }: { label: string } & ComponentProps<typeof Input>) {
  const id = useId();
  return (
    <Field data-invalid={props["aria-invalid"] || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} autoComplete="off" {...props} />
    </Field>
  );
}

/** Euros typed with the numeric keypad; the form only ever sees integer cents. */
export function MoneyField({
  label,
  value,
  onChange,
  invalid,
  children,
}: {
  label: string;
  value: number | undefined;
  onChange: (cents: number | undefined) => void;
  invalid?: boolean;
  /** Shortcuts shown under the input (e.g. "the whole cash box"). */
  children?: ReactNode;
}) {
  const id = useId();
  const [text, setText] = useState(value === undefined ? "" : (value / 100).toFixed(2));
  // The value was set from outside (a shortcut, a prefill): show it.
  const shown = parseEuros(text) === value ? text : value === undefined ? "" : (value / 100).toFixed(2);
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{m.bk_amount_euro({ label })}</FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0,00"
        value={shown}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          setText(event.target.value);
          onChange(parseEuros(event.target.value));
        }}
      />
      {children}
    </Field>
  );
}

/** Fields a form can do without, tucked away so the common case is a short form. */
export function MoreDetails({ defaultOpen = false, children }: { defaultOpen?: boolean; children: ReactNode }) {
  return (
    <Collapsible defaultOpen={defaultOpen}>
      <CollapsibleTrigger render={<Button type="button" variant="outline" className="w-full justify-between" />}>
        {m.bk_more_details()}
        <ChevronDown className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <FieldGroup className="pt-4">{children}</FieldGroup>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * One idempotency key per thing being added: tapping "add" again after a lost answer reuses the
 * key and gets the person the first tap added; another name gets a key of its own.
 */
export function useAddKeys() {
  const keys = useRef(new Map<string, string>());
  return (what: string) => {
    const key = keys.current.get(what) ?? crypto.randomUUID();
    keys.current.set(what, key);
    return key;
  };
}

/**
 * Search a person (or supplier) by name and pick one. With a `tag` the short list of everyone
 * carrying it is offered straight away; without one, typing a new name offers to add it.
 */
export function PartyPicker({
  orgSlug,
  label,
  tag,
  value,
  onChange,
  canAdd,
  invalid,
}: {
  orgSlug: string;
  label: string;
  tag?: string | undefined;
  value: string | undefined;
  onChange: (partyId: string | undefined, name?: string) => void;
  canAdd?: boolean;
  invalid?: boolean;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const term = query.trim();
  const partyOptions = (partyId: string) => orpc.directory.getParty.queryOptions({ input: { orgSlug, id: partyId } });
  const selected = useQuery({ ...partyOptions(value ?? ""), enabled: Boolean(value) });
  const search = useQuery({
    ...orpc.directory.resolveParty.queryOptions({
      input: { orgSlug, query: term, ...(tag ? { filterTag: tag } : {}) },
    }),
    enabled: !value && (Boolean(tag) || term.length >= 2),
    placeholderData: (previous) => previous,
  });
  const candidates = search.data?.candidates ?? [];
  // Offered only once the search for exactly this name has answered: adding while results are
  // still on their way is how one person ends up in the directory twice.
  const isNew =
    term.length >= 2 &&
    search.isSuccess &&
    !search.isPlaceholderData &&
    !candidates.some((candidate) => candidate.displayName.toLowerCase() === term.toLowerCase());

  const addKey = useAddKeys();

  function pick(party: { id: string; displayName: string }) {
    // The name is already known: no need to fetch it again for the "selected" line.
    queryClient.setQueryData(partyOptions(party.id).queryKey, party as never);
    setQuery("");
    onChange(party.id, party.displayName);
  }
  async function add() {
    try {
      // Suppliers and customers of commercial sales are mostly companies; the directory can say otherwise.
      const business = tag === "supplier" || tag === "customer";
      const party = await client.directory.createParty({
        orgSlug,
        kind: business ? "organization" : "person",
        displayName: term,
        tags: business ? [tag] : [],
        idempotencyKey: addKey(term),
      });
      toast.success(m.bk_person_added({ name: party.displayName }));
      pick(party);
    } catch (error) {
      showError(error);
    }
  }

  if (value) {
    return (
      <Field>
        <FieldLabel>{label}</FieldLabel>
        <Item variant="outline" size="sm">
          <ItemContent>
            <ItemTitle>{selected.data?.displayName ?? "…"}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>
              {m.bk_people_change()}
            </Button>
          </ItemActions>
        </Item>
      </Field>
    );
  }
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="search"
        autoComplete="off"
        placeholder={m.bk_people_search()}
        value={query}
        aria-invalid={invalid || undefined}
        onChange={(event) => setQuery(event.target.value)}
      />
      {search.isEnabled && (
        <ul className="grid gap-1" aria-label={label}>
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <Button
                type="button"
                variant="outline"
                className="w-full justify-between"
                onClick={() => pick(candidate)}
              >
                <span className="truncate">{candidate.displayName}</span>
                {candidate.isActiveMember && <Badge variant="secondary">{m.bk_member_active()}</Badge>}
              </Button>
            </li>
          ))}
          {search.isSuccess && candidates.length === 0 && !(canAdd && isNew) && (
            <li>
              <FieldDescription>{m.bk_people_none()}</FieldDescription>
            </li>
          )}
          {canAdd && isNew && (
            <li>
              <Button type="button" variant="ghost" className="w-full justify-start" onClick={() => void add()}>
                <UserPlus aria-hidden /> {m.bk_people_add({ name: term })}
              </Button>
            </li>
          )}
        </ul>
      )}
    </Field>
  );
}

const statusLabel = { draft: m.bk_status_draft, posted: m.bk_status_posted, voided: m.bk_status_voided };

export function StatusBadge({ operation }: { operation: Pick<Operation, "status" | "channel"> }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {operation.channel === "mcp_agent" && <Badge variant="outline">{m.bk_channel_ai()}</Badge>}
      {operation.status !== "posted" && (
        <Badge variant={operation.status === "voided" ? "destructive" : "secondary"}>
          {statusLabel[operation.status]()}
        </Badge>
      )}
    </span>
  );
}

/** What happened, in one sentence each: tap one for its detail. */
export function OperationList({
  orgSlug,
  operations,
  empty,
}: {
  orgSlug: string;
  operations: Operation[] | undefined;
  empty: string;
}) {
  if (!operations) return null;
  if (operations.length === 0) return <Nothing>{empty}</Nothing>;
  return (
    <ul className="grid gap-2">
      {operations.map((operation) => (
        <li key={operation.id}>
          <Item
            variant="outline"
            render={<Link to="/org/$orgSlug/bookkeeping/operations/$opId" params={{ orgSlug, opId: operation.id }} />}
          >
            <ItemContent className={cn(operation.status === "voided" && "text-muted-foreground line-through")}>
              <ItemTitle className={row}>{summarizeOperation(operation.summary)}</ItemTitle>
              <ItemDescription>{formatDay(operation.occurredOn)}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <StatusBadge operation={operation} />
            </ItemActions>
          </Item>
        </li>
      ))}
    </ul>
  );
}

/** An open charge or payable: what it is, and how much of it is still open. */
export function OpenItemLine({
  item,
}: {
  item: Pick<OpenItem, "description" | "itemDate" | "openCents" | "originalAmountCents">;
}) {
  const partly = item.openCents !== item.originalAmountCents;
  return (
    <span className="flex flex-1 items-start justify-between gap-3">
      <span className="grid gap-1">
        <span>{item.description}</span>
        <span className="text-muted-foreground text-xs">{formatDay(item.itemDate)}</span>
      </span>
      <span className="shrink-0 text-end tabular-nums">
        {partly
          ? m.bk_open_of({ open: formatCents(item.openCents), original: formatCents(item.originalAmountCents) })
          : formatCents(item.openCents)}
      </span>
    </span>
  );
}

/** Shown in place of a page whose data could not be loaded — most often, the role may not see it. */
export function RouteError({ error }: { error: unknown }) {
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden />
      <AlertTitle>{translateDomainError(error, { fallback: m.bk_load_failed() })}</AlertTitle>
    </Alert>
  );
}

/** What can be done with a draft: record it as it is, reopen it in its form, or throw it away. */
export function DraftActions({
  orgSlug,
  operation,
  canApprove,
  onDone,
}: {
  orgSlug: string;
  operation: Operation;
  canApprove: boolean;
  onDone?: (action: "approve" | "discard") => void;
}) {
  const refresh = useRefreshBooks();
  const [discarding, setDiscarding] = useState(false);
  const act = useMutation({
    mutationFn: async (action: "approve" | "discard") => {
      const input = { orgSlug, id: operation.id };
      if (action === "discard") return void (await client.bookkeeping.discardDraft(input));
      return client.bookkeeping.approveDraft(input);
    },
    onError: showError,
    onSuccess: async (approved, action) => {
      await refresh();
      toast.success(approved ? summarizeOperation(approved.operation.summary) : m.bk_draft_discarded());
      showWarnings(approved?.warnings ?? []);
      setDiscarding(false);
      onDone?.(action);
    },
  });
  return (
    <div className="flex flex-wrap gap-2">
      {canApprove && (
        <Button disabled={act.isPending} onClick={() => act.mutate("approve")}>
          <Check aria-hidden /> {m.bk_draft_approve()}
        </Button>
      )}
      <Link
        to="/org/$orgSlug/bookkeeping/new/$recipeId"
        params={{ orgSlug, recipeId: operation.recipeId }}
        search={{ draft: operation.id }}
        className={buttonVariants({ variant: "outline" })}
      >
        <Pencil aria-hidden /> {m.bk_draft_edit()}
      </Link>
      <Button variant="ghost" disabled={act.isPending} onClick={() => setDiscarding(true)}>
        <Trash2 aria-hidden /> {m.bk_draft_discard()}
      </Button>
      {/* A discarded draft is gone for good, so it takes a second tap that says what goes. */}
      <Dialog open={discarding} onOpenChange={setDiscarding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_draft_discard_title()}</DialogTitle>
            <DialogDescription>
              {m.bk_draft_discard_description({ summary: summarizeOperation(operation.summary) })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{m.bk_draft_keep()}</DialogClose>
            <Button variant="destructive" disabled={act.isPending} onClick={() => act.mutate("discard")}>
              <Trash2 aria-hidden /> {m.bk_draft_discard()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
