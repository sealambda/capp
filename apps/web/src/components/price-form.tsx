import type { AppRouterClient } from "@capp/api";
import { PRICE_KINDS } from "@capp/api/schemas";
import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@capp/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { cn } from "@capp/ui/lib/utils";
import { useStore } from "@tanstack/react-form";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { MoneyField, PartyPicker, showError, today, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { isRetired, type Price } from "~/components/price-table.tsx";
import { client } from "~/lib/orpc.ts";

type Federation = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>["federations"][number];

type PriceKind = keyof typeof PRICE_KINDS;

type ShareDraft = { partyId: string; name: string; amountCents: number | undefined };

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

const sharesPayload = (shares: ShareDraft[]) =>
  Object.fromEntries(shares.map((share) => [share.partyId, share.amountCents ?? 0]));

const sharedCents = (shares: ShareDraft[]) => shares.reduce((sum, share) => sum + (share.amountCents ?? 0), 0);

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

export function NewPriceForm({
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

export function EditPriceForm({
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
