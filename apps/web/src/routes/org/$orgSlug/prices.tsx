import type { AppRouterClient } from "@capp/api";
import { PRICE_KINDS } from "@capp/api/schemas";
import { formatCents, formatDay, priceLabel } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Checkbox } from "@capp/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@capp/ui/components/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { cn } from "@capp/ui/lib/utils";
import { useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { CopyPlus, EllipsisVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  Chips,
  MoneyField,
  Nothing,
  PageHeader,
  PartyPicker,
  RouteError,
  showError,
  today,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import { byText, columnsOf, DataTable } from "~/components/data-table.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { cardDisplayName } from "~/components/membership.tsx";
import { client, orpc } from "~/lib/orpc.ts";

// Every price, each under its own code. Owners and admins can add (from scratch or from an
// existing price), edit (amount, shares, dates, tags, conditions), and
// delete prices. Recorded operations carry their own price snapshot so history never shifts.

type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];
type Federation = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>["federations"][number];
type PriceKind = keyof typeof PRICE_KINDS;
type ShareDraft = { partyId: string; name: string; amountCents: number | undefined };

const searchSchema = z.object({
  q: z.string().max(120).optional(),
  tag: z.string().max(40).optional(),
  retired: z.boolean().optional(),
});

const pricesQuery = (orgSlug: string) => orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } });
const pickersQuery = (orgSlug: string) => orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } });

export const Route = createFileRoute("/org/$orgSlug/prices")({
  validateSearch: searchSchema,
  loader: ({ context: { queryClient }, params: { orgSlug } }) =>
    Promise.all([
      queryClient.ensureQueryData(pricesQuery(orgSlug)),
      queryClient.ensureQueryData(pickersQuery(orgSlug)),
    ]),
  errorComponent: RouteError,
  component: PricesPage,
});

const KIND_LABELS: Record<PriceKind, () => string> = {
  card: m.bk_prices_kind_card,
  licence_course: m.bk_prices_kind_licence_course,
  sailing_course: m.bk_prices_kind_sailing_course,
  outing: m.bk_prices_kind_outing,
  rental: m.bk_prices_kind_rental,
  instructor_reimbursement: m.bk_prices_kind_instructor_reimbursement,
};

const splitTags = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);

const formatConditions = (conditions: Record<string, string>) =>
  Object.entries(conditions)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");

const parseConditions = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split(",")
      .map((pair) => pair.trim())
      .filter(Boolean)
      .flatMap((pair) => {
        const at = pair.indexOf("=");
        if (at <= 0) return [];
        const key = pair.slice(0, at).trim();
        const value = pair.slice(at + 1).trim();
        return key && value ? [[key, value] as const] : [];
      }),
  );

const isRetired = (price: Price) => price.retiredOn !== null && price.retiredOn <= today();

const sharesPayload = (shares: ShareDraft[]) =>
  Object.fromEntries(shares.map((share) => [share.partyId, share.amountCents ?? 0]));

const sharedCents = (shares: ShareDraft[]) => shares.reduce((sum, share) => sum + (share.amountCents ?? 0), 0);

function PricesPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const refresh = useRefreshBooks();
  // Mirrors the server policy (`bk:prices:manage`); the server still enforces it.
  const { role } = Route.useRouteContext().organization;
  const canManage = role === "owner" || role === "admin";
  const { data: prices } = useSuspenseQuery(pricesQuery(orgSlug));
  const { data: pickers } = useSuspenseQuery(pickersQuery(orgSlug));
  const [editing, setEditing] = useState<
    { mode: "create" } | { mode: "copy"; price: Price } | { mode: "edit"; price: Price } | null
  >(null);
  const [deleting, setDeleting] = useState<Price | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const tags = [...new Set(prices.flatMap((price) => price.tags))].sort();
  const query = search.q?.trim().toLowerCase();
  const shown = prices.filter(
    (price) =>
      (search.retired || !isRetired(price)) &&
      (!search.tag || price.tags.includes(search.tag)) &&
      (!query || `${price.code} ${price.name}`.toLowerCase().includes(query)),
  );
  const retiredId = useId();

  async function confirmDelete() {
    if (!deleting) return;
    setIsDeleting(true);
    try {
      await client.bookkeeping.deletePrice({ orgSlug, code: deleting.code });
      await refresh();
      toast.success(m.bk_prices_deleted({ name: deleting.name }));
      setDeleting(null);
    } catch (error) {
      showError(error);
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <>
      <div data-wide hidden />
      <PageHeader title={m.bk_prices()} description={m.bk_prices_description()}>
        {canManage && (
          <Button onClick={() => setEditing({ mode: "create" })}>
            <Plus aria-hidden /> {m.bk_prices_new()}
          </Button>
        )}
      </PageHeader>
      <div className="grid gap-4">
        <Input
          type="search"
          aria-label={m.bk_prices_search()}
          placeholder={m.bk_prices_search()}
          defaultValue={search.q ?? ""}
          onChange={(event) =>
            void navigate({ search: (current) => ({ ...current, q: event.target.value || undefined }), replace: true })
          }
        />
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Chips
            label={m.bk_prices_tag()}
            value={search.tag ?? ""}
            options={[{ value: "", label: m.dir_filter_any() }, ...tags.map((tag) => ({ value: tag, label: tag }))]}
            onChange={(tag) => void navigate({ search: (current) => ({ ...current, tag: tag || undefined }) })}
          />
          <Field orientation="horizontal" className="w-auto">
            <Checkbox
              id={retiredId}
              checked={search.retired === true}
              onCheckedChange={(checked) =>
                void navigate({ search: (current) => ({ ...current, retired: checked || undefined }) })
              }
            />
            <FieldLabel htmlFor={retiredId}>{m.bk_prices_show_retired()}</FieldLabel>
          </Field>
        </div>
      </div>
      {shown.length === 0 ? (
        <Nothing>{m.dir_none()}</Nothing>
      ) : (
        <PriceTable
          prices={shown}
          cardTypes={pickers.cardTypes}
          onCopy={canManage ? (price) => setEditing({ mode: "copy", price }) : undefined}
          onEdit={canManage ? (price) => setEditing({ mode: "edit", price }) : undefined}
          onDelete={canManage ? (price) => setDeleting(price) : undefined}
        />
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.mode === "create"
                ? m.bk_prices_new()
                : editing?.mode === "copy"
                  ? m.bk_prices_new_from({ name: editing.price.name })
                  : m.bk_prices_edit({ name: editing?.price.name ?? "" })}
            </DialogTitle>
          </DialogHeader>
          {editing?.mode === "create" && (
            <NewPriceForm orgSlug={orgSlug} federations={pickers.federations} onDone={() => setEditing(null)} />
          )}
          {editing?.mode === "copy" && (
            <NewPriceForm
              orgSlug={orgSlug}
              source={editing.price}
              federations={pickers.federations}
              onDone={() => setEditing(null)}
            />
          )}
          {editing?.mode === "edit" && (
            <EditPriceForm
              orgSlug={orgSlug}
              price={editing.price}
              federations={pickers.federations}
              onDone={() => setEditing(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_prices_delete_title({ name: deleting?.name ?? "" })}</DialogTitle>
            <DialogDescription>{m.bk_prices_delete_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {m.cancel()}
            </Button>
            <Button variant="destructive" disabled={isDeleting} onClick={() => void confirmDelete()}>
              {m.bk_prices_delete({ name: deleting?.code ?? "" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const column = columnsOf<Price>();

function PriceTable({
  prices,
  cardTypes,
  onCopy,
  onEdit,
  onDelete,
}: {
  prices: Price[];
  cardTypes: { code: string; name: string }[];
  onCopy: ((price: Price) => void) | undefined;
  onEdit: ((price: Price) => void) | undefined;
  onDelete: ((price: Price) => void) | undefined;
}) {
  const columns = useMemo(
    () =>
      column.columns([
        column.accessor("name", {
          header: () => m.bk_prices_col_name(),
          sortFn: byText,
          cell: ({ row }) => (
            <div className="flex min-h-10 flex-col justify-center px-2 py-1">
              <span className="font-medium">{row.original.name}</span>
              <span className="text-muted-foreground text-xs">{row.original.code}</span>
            </div>
          ),
        }),
        column.accessor("grossAmountCents", {
          header: () => m.bk_field_amount(),
          meta: { numeric: true },
          cell: ({ row }) => (
            <div className="flex flex-col items-end">
              <span className="tabular-nums">{formatCents(row.original.grossAmountCents)}</span>
              {row.original.shares.length > 0 && (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {row.original.shares.map((share) => `${share.name} ${formatCents(share.amountCents)}`).join(" · ")}
                </span>
              )}
            </div>
          ),
        }),
        column.accessor("validFrom", {
          header: () => m.bk_prices_col_from(),
          cell: (context) => formatDay(context.getValue()),
        }),
        column.accessor("retiredOn", {
          header: () => m.bk_prices_col_retired(),
          cell: (context) => {
            const retiredOn = context.getValue();
            return retiredOn ? formatDay(retiredOn) : "";
          },
        }),
        column.display({
          id: "conditions",
          header: () => m.bk_prices_col_conditions(),
          cell: ({ row: { original } }) => {
            const { cardType, ...conditions } = original.conditions;
            return priceLabel(
              cardType ? { cardType: cardDisplayName(cardType, cardTypes), ...conditions } : conditions,
            );
          },
        }),
        column.display({
          id: "tags",
          header: () => m.bk_prices_col_tags(),
          cell: ({ row }) => (
            <span className="flex flex-wrap gap-1">
              {row.original.tags.map((tag) => (
                <Badge key={tag} variant="outline">
                  {tag}
                </Badge>
              ))}
            </span>
          ),
        }),
        ...(onCopy && onEdit && onDelete
          ? [
              column.display({
                id: "actions",
                header: () => <span className="sr-only">{m.bk_draft_edit()}</span>,
                cell: ({ row }) => (
                  // One menu a row, its actions in words: three icons a row made a wall of buttons.
                  <span className="flex justify-end">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={m.bk_prices_actions({ name: row.original.name })}
                          />
                        }
                      >
                        <EllipsisVertical aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => onEdit(row.original)}>
                          <Pencil aria-hidden /> {m.bk_draft_edit()}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onCopy(row.original)}>
                          <CopyPlus aria-hidden /> {m.bk_prices_duplicate()}
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => onDelete(row.original)}>
                          <Trash2 aria-hidden /> {m.bk_prices_remove()}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                ),
              }),
            ]
          : []),
      ]),
    [cardTypes, onCopy, onEdit, onDelete],
  );
  return (
    <DataTable
      columns={columns}
      data={prices}
      rowId={(price) => price.code}
      rowClassName={(price) => cn(isRetired(price) && "text-muted-foreground")}
    />
  );
}

/** Who gets a part of a price, and how much: the federations at hand, any supplier by name. */
function SharesEditor({
  orgSlug,
  grossCents,
  shares,
  federations,
  attempted,
  onChange,
}: {
  orgSlug: string;
  grossCents: number | undefined;
  shares: ShareDraft[];
  federations: Federation[];
  attempted: boolean;
  onChange: (next: ShareDraft[]) => void;
}) {
  const [picking, setPicking] = useState(false);
  const isUsed = (partyId: string) => shares.some((share) => share.partyId === partyId);
  const add = (partyId: string, name: string) => {
    if (!isUsed(partyId)) onChange([...shares, { partyId, name, amountCents: undefined }]);
  };
  const clubKeeps = (grossCents ?? 0) - sharedCents(shares);

  return (
    <FieldSet>
      <FieldLegend variant="label">{m.bk_prices_shares()}</FieldLegend>
      <FieldDescription>{m.bk_prices_shares_hint()}</FieldDescription>
      {shares.map((share, at) => (
        <div key={share.partyId} className="flex items-end gap-2">
          <MoneyField
            label={m.bk_prices_share({ party: share.name })}
            value={share.amountCents}
            onChange={(amountCents) => onChange(shares.map((row, idx) => (idx === at ? { ...row, amountCents } : row)))}
            invalid={attempted && (!share.amountCents || clubKeeps < 0)}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={m.bk_prices_remove_share({ party: share.name })}
            onClick={() => onChange(shares.filter((_, idx) => idx !== at))}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ))}
      {grossCents !== undefined && shares.length > 0 && (
        <FieldDescription className={cn(clubKeeps < 0 && "text-destructive")}>
          {m.bk_prices_club_keeps({ amount: formatCents(clubKeeps) })}
        </FieldDescription>
      )}
      {picking && (
        <PartyPicker
          orgSlug={orgSlug}
          label={m.bk_field_supplier()}
          tag="supplier"
          value={undefined}
          onChange={(partyId, name) => {
            if (partyId && name) add(partyId, name);
            setPicking(false);
          }}
          canAdd
        />
      )}
      <div className="flex flex-wrap gap-2">
        {federations
          .filter(({ id }) => !isUsed(id))
          .map(({ id, displayName }) => (
            <Button key={id} type="button" variant="outline" size="sm" onClick={() => add(id, displayName)}>
              <Plus aria-hidden /> {displayName}
            </Button>
          ))}
        {!picking && (
          <Button type="button" variant="outline" size="sm" onClick={() => setPicking(true)}>
            <Plus aria-hidden /> {m.bk_prices_add_supplier()}
          </Button>
        )}
      </div>
    </FieldSet>
  );
}

const sharesSchema = z.array(
  z.object({ partyId: z.string(), name: z.string(), amountCents: z.number().int().positive() }),
);
const sharesFit = ({ amount, shares }: { amount: number; shares: ShareDraft[] }) => sharedCents(shares) <= amount;

const newPriceSchema = z
  .object({
    kind: z.string(),
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/),
    name: z.string().trim().min(1).max(120),
    amount: z.number().int().positive(),
    validFrom: z.iso.date(),
    tags: z.string(),
    conditions: z.string(),
    shares: sharesSchema,
    replace: z.boolean(),
  })
  .refine(sharesFit, { path: ["shares"] });

function NewPriceForm({
  orgSlug,
  source,
  federations,
  onDone,
}: {
  orgSlug: string;
  source?: Price;
  federations: Federation[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const replaceId = useId();
  const kindId = useId();

  const form = useAppForm({
    defaultValues: {
      kind: "sailing_course" as string,
      code: "",
      name: source?.name ?? "",
      amount: source?.grossAmountCents as number | undefined,
      validFrom: source ? ([today(), source.validFrom].sort().at(-1) ?? today()) : today(),
      tags: source ? source.tags.join(", ") : PRICE_KINDS.sailing_course.tags.join(", "),
      conditions: source ? formatConditions(source.conditions) : "",
      shares: (source?.shares ?? []) as ShareDraft[],
      replace: source ? !isRetired(source) : false,
    },
    validators: { onChange: newPriceSchema },
    onSubmit: async ({ value }) => {
      try {
        const created = await client.bookkeeping.createPrice({
          orgSlug,
          ...(source ? { from: source.code } : { kind: value.kind as PriceKind }),
          code: value.code,
          name: value.name,
          grossAmountCents: value.amount ?? 0,
          validFrom: value.validFrom,
          tags: splitTags(value.tags),
          conditions: parseConditions(value.conditions),
          shares: sharesPayload(value.shares),
          replace: source ? value.replace : false,
        });
        await refresh();
        toast.success(m.bk_prices_added({ name: created.name }));
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  const amount = useStore(form.store, (state) => state.values.amount);
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  const kindKeys = Object.keys(PRICE_KINDS) as PriceKind[];

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        {!source && (
          <form.AppField name="kind">
            {(field) => (
              <Field>
                <FieldLabel htmlFor={kindId}>{m.bk_prices_kind()}</FieldLabel>
                <NativeSelect
                  id={kindId}
                  className="w-full"
                  value={field.state.value}
                  onChange={(event) => {
                    const nextKind = event.target.value as PriceKind;
                    field.handleChange(nextKind);
                    form.setFieldValue("tags", PRICE_KINDS[nextKind].tags.join(", "));
                  }}
                >
                  {kindKeys.map((key) => (
                    <NativeSelectOption key={key} value={key}>
                      {KIND_LABELS[key]()}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </form.AppField>
        )}
        <form.AppField name="code">
          {(field) => (
            <>
              <field.TextField label={m.dir_code()} autoFocus />
              <FieldDescription>{m.bk_prices_code_hint()}</FieldDescription>
            </>
          )}
        </form.AppField>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="amount">
          {(field) => (
            <MoneyField
              label={m.bk_field_amount()}
              value={field.state.value}
              onChange={field.handleChange}
              invalid={attempted && !field.state.meta.isValid}
            />
          )}
        </form.AppField>
        <form.AppField name="shares">
          {(field) => (
            <SharesEditor
              orgSlug={orgSlug}
              grossCents={amount}
              shares={field.state.value}
              federations={federations}
              attempted={attempted}
              onChange={field.handleChange}
            />
          )}
        </form.AppField>
        <form.AppField name="validFrom">
          {(field) => <field.TextField label={m.bk_prices_valid_from()} type="date" />}
        </form.AppField>
        <form.AppField name="tags">
          {(field) => (
            <>
              <field.TextField label={m.bk_prices_tags_field()} />
              <FieldDescription>{m.bk_prices_tags_hint()}</FieldDescription>
            </>
          )}
        </form.AppField>
        <form.AppField name="conditions">
          {(field) => (
            <>
              <field.TextField label={m.bk_prices_conditions_field()} />
              <FieldDescription>{m.bk_prices_conditions_hint()}</FieldDescription>
            </>
          )}
        </form.AppField>
        {source && (
          <form.AppField name="replace">
            {(field) => (
              <Field orientation="horizontal">
                <Checkbox
                  id={replaceId}
                  checked={field.state.value}
                  onCheckedChange={(checked) => field.handleChange(checked)}
                />
                <FieldLabel htmlFor={replaceId}>{m.bk_prices_replace({ name: source.name })}</FieldLabel>
              </Field>
            )}
          </form.AppField>
        )}
        <form.AppForm>
          <form.SubmitButton>{m.bk_prices_new()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}

const editPriceSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    amount: z.number().int().positive(),
    validFrom: z.iso.date(),
    tags: z.string(),
    conditions: z.string(),
    shares: sharesSchema,
    retiredOn: z.union([z.literal(""), z.iso.date()]),
  })
  .refine(sharesFit, { path: ["shares"] });

function EditPriceForm({
  orgSlug,
  price,
  federations,
  onDone,
}: {
  orgSlug: string;
  price: Price;
  federations: Federation[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();

  const form = useAppForm({
    defaultValues: {
      name: price.name,
      amount: price.grossAmountCents as number | undefined,
      validFrom: price.validFrom,
      tags: price.tags.join(", "),
      conditions: formatConditions(price.conditions),
      shares: price.shares as ShareDraft[],
      retiredOn: price.retiredOn ?? "",
    },
    validators: { onChange: editPriceSchema },
    onSubmit: async ({ value }) => {
      try {
        const saved = await client.bookkeeping.updatePrice({
          orgSlug,
          code: price.code,
          name: value.name,
          grossAmountCents: value.amount ?? price.grossAmountCents,
          validFrom: value.validFrom,
          tags: splitTags(value.tags),
          conditions: parseConditions(value.conditions),
          shares: sharesPayload(value.shares),
          retiredOn: value.retiredOn || null,
        });
        await refresh();
        toast.success(m.bk_prices_updated({ name: saved.name }));
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  const amount = useStore(form.store, (state) => state.values.amount);
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <FieldDescription>{price.code}</FieldDescription>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="amount">
          {(field) => (
            <MoneyField
              label={m.bk_field_amount()}
              value={field.state.value}
              onChange={field.handleChange}
              invalid={attempted && !field.state.meta.isValid}
            />
          )}
        </form.AppField>
        <form.AppField name="shares">
          {(field) => (
            <SharesEditor
              orgSlug={orgSlug}
              grossCents={amount}
              shares={field.state.value}
              federations={federations}
              attempted={attempted}
              onChange={field.handleChange}
            />
          )}
        </form.AppField>
        <div className="grid gap-4 sm:grid-cols-2">
          <form.AppField name="validFrom">
            {(field) => <field.TextField label={m.bk_prices_valid_from()} type="date" />}
          </form.AppField>
          <form.AppField name="retiredOn">
            {(field) => <field.TextField label={m.bk_prices_retired_field()} type="date" />}
          </form.AppField>
        </div>
        <FieldDescription>{m.bk_prices_retired_hint()}</FieldDescription>
        <form.AppField name="tags">
          {(field) => (
            <>
              <field.TextField label={m.bk_prices_tags_field()} />
              <FieldDescription>{m.bk_prices_tags_hint()}</FieldDescription>
            </>
          )}
        </form.AppField>
        <form.AppField name="conditions">
          {(field) => (
            <>
              <field.TextField label={m.bk_prices_conditions_field()} />
              <FieldDescription>{m.bk_prices_conditions_hint()}</FieldDescription>
            </>
          )}
        </form.AppField>
        <form.AppForm>
          <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
