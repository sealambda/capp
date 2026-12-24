import { formatCents, optionLabel } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@capp/ui/components/field";
import { NativeSelectOption } from "@capp/ui/components/native-select";
import { cn } from "@capp/ui/lib/utils";
import { useStore } from "@tanstack/react-form";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { MoneyField, MoreDetails, PartyPicker, showError, today, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { isRetired, type Price } from "~/components/price-table.tsx";
import type { Pickers } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";

type Federation = Pickers["federations"][number];

type ShareDraft = { partyId: string; name: string; amountCents: number | undefined };

const VAT_RATES = ["2200", "1000", "500", "400", "0"] as const;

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

/** A price that already exists may have no tag, and there the field is out of sight: only a new one, or a copy, is asked for it. */
const priceSchema = (isNew: boolean) =>
  z
    .object({
      defaultAccountCode: z.string(),
      payableAccountCode: z.string(),
      commercialAccountCode: z.string(),
      commercialVatRateBps: z.string(),
      code: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/, { error: () => m.bk_prices_code_format() }),
      name: z.string().trim().min(1).max(120),
      amount: z.number().int().positive(),
      validFrom: z.iso.date(),
      retiredOn: z.union([z.literal(""), z.iso.date()]),
      tags: z.string().refine((text) => !isNew || splitTags(text).length > 0, { error: () => m.validation_required() }),
      conditions: z.string(),
      shares: sharesSchema,
      replace: z.boolean(),
    })
    .refine(sharesFit, { path: ["shares"] });

/**
 * A new price, from scratch or copied from `price`; or, `editing`, that price itself. What a price
 * can do without is under "More details".
 */
export function PriceForm({
  orgSlug,
  price,
  editing = false,
  pickers,
  knownTags,
  onDone,
}: {
  orgSlug: string;
  price: Price | undefined;
  editing?: boolean;
  pickers: Pickers;
  knownTags: string[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const replaceId = useId();
  const isExpenseAccount = (code: string) => pickers.expenseAccounts.some((account) => account.code === code);
  const commercialAccounts = pickers.incomeAccounts.filter((account) => account.fiscalNature === "commercial");
  const firstIncome =
    pickers.incomeAccounts.find((account) => account.fiscalNature === "institutional") ?? pickers.incomeAccounts[0];

  const form = useAppForm({
    defaultValues: {
      defaultAccountCode: firstIncome?.code ?? "",
      payableAccountCode: "",
      commercialAccountCode: "",
      commercialVatRateBps: "2200",
      code: editing && price ? price.code : "",
      name: price?.name ?? "",
      amount: price?.grossAmountCents as number | undefined,
      // A copy starts today, unless the price it is taken from has yet to start.
      validFrom: price && (editing || price.validFrom > today()) ? price.validFrom : today(),
      retiredOn: (editing && price?.retiredOn) || "",
      tags: price?.tags.join(", ") ?? "",
      conditions: price ? formatConditions(price.conditions) : "",
      shares: (price?.shares ?? []) as ShareDraft[],
      replace: price ? !isRetired(price) : false,
    },
    validators: { onChange: priceSchema(!editing) },
    onSubmit: async ({ value }) => {
      const shown = {
        orgSlug,
        code: value.code,
        name: value.name,
        grossAmountCents: value.amount ?? 0,
        validFrom: value.validFrom,
        tags: splitTags(value.tags),
        conditions: parseConditions(value.conditions),
        shares: sharesPayload(value.shares),
      };
      // Where the money goes is said once, from scratch: a copy takes it from its source.
      const accounts = isExpenseAccount(value.defaultAccountCode)
        ? { payableAccountCode: value.payableAccountCode || null }
        : {
            commercialAccountCode: value.commercialAccountCode || null,
            ...(value.commercialAccountCode ? { commercialVatRateBps: Number(value.commercialVatRateBps) } : {}),
          };
      try {
        const saved = editing
          ? await client.bookkeeping.updatePrice({ ...shown, retiredOn: value.retiredOn || null })
          : await client.bookkeeping.createPrice({
              ...shown,
              ...(price
                ? { from: price.code, replace: value.replace }
                : { defaultAccountCode: value.defaultAccountCode, ...accounts }),
            });
        await refresh();
        toast.success(editing ? m.bk_prices_updated({ name: saved.name }) : m.bk_prices_added({ name: saved.name }));
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  const { amount, defaultAccountCode, commercialAccountCode } = useStore(form.store, (state) => state.values);
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  const isExpense = !price && isExpenseAccount(defaultAccountCode);

  const none = <NativeSelectOption value="">—</NativeSelectOption>;
  const accountOptions = (accounts: { code: string; name: string }[]) =>
    accounts.map((account) => (
      <NativeSelectOption key={account.code} value={account.code}>
        {account.name}
      </NativeSelectOption>
    ));
  const tagsField = (
    <form.AppField name="tags">
      {(field) => {
        const chosen = splitTags(field.state.value);
        return (
          <>
            <field.TextField label={m.bk_prices_tags_field()} description={m.bk_prices_tags_hint()} />
            <div className="flex flex-wrap gap-1.5">
              {knownTags.map((tag) => (
                <Button
                  key={tag}
                  type="button"
                  size="sm"
                  variant={chosen.includes(tag) ? "secondary" : "outline"}
                  aria-pressed={chosen.includes(tag)}
                  onClick={() =>
                    field.handleChange(
                      (chosen.includes(tag) ? chosen.filter((other) => other !== tag) : [...chosen, tag]).join(", "),
                    )
                  }
                >
                  {tag}
                </Button>
              ))}
            </div>
          </>
        );
      }}
    </form.AppField>
  );

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        {editing ? (
          <FieldDescription>{price?.code}</FieldDescription>
        ) : (
          <form.AppField name="code">
            {(field) => <field.TextField label={m.dir_code()} description={m.bk_prices_code_hint()} autoFocus />}
          </form.AppField>
        )}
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
        {!price && (
          <form.AppField
            name="defaultAccountCode"
            listeners={{ onChange: ({ value }) => isExpenseAccount(value) && form.setFieldValue("shares", []) }}
          >
            {(field) => (
              <field.SelectField label={m.bk_prices_account()}>
                <optgroup label={m.bk_prices_account_income()}>{accountOptions(pickers.incomeAccounts)}</optgroup>
                <optgroup label={m.bk_prices_account_expense()}>{accountOptions(pickers.expenseAccounts)}</optgroup>
              </field.SelectField>
            )}
          </form.AppField>
        )}
        {!editing && tagsField}
        {!isExpense && (
          <form.AppField name="shares">
            {(field) => (
              <SharesEditor
                orgSlug={orgSlug}
                grossCents={amount}
                shares={field.state.value}
                federations={pickers.federations}
                attempted={attempted}
                onChange={field.handleChange}
              />
            )}
          </form.AppField>
        )}
        <form.AppField name="validFrom">
          {(field) => <field.TextField label={m.bk_prices_valid_from()} type="date" />}
        </form.AppField>
        {editing && (
          <form.AppField name="retiredOn">
            {(field) => (
              <field.TextField
                label={m.bk_prices_retired_field()}
                description={m.bk_prices_retired_hint()}
                type="date"
              />
            )}
          </form.AppField>
        )}
        {price && !editing && (
          <form.AppField name="replace">
            {(field) => (
              <Field orientation="horizontal">
                <Checkbox id={replaceId} checked={field.state.value} onCheckedChange={field.handleChange} />
                <FieldLabel htmlFor={replaceId}>{m.bk_prices_replace({ name: price.name })}</FieldLabel>
              </Field>
            )}
          </form.AppField>
        )}
        <MoreDetails defaultOpen={Object.keys(price?.conditions ?? {}).length > 0}>
          {editing && tagsField}
          <form.AppField name="conditions">
            {(field) => (
              <field.TextField label={m.bk_prices_conditions_field()} description={m.bk_prices_conditions_hint()} />
            )}
          </form.AppField>
          {isExpense && (
            <form.AppField name="payableAccountCode">
              {(field) => (
                <field.SelectField label={m.bk_prices_payable_account()}>
                  {none}
                  {accountOptions(pickers.payableAccounts)}
                </field.SelectField>
              )}
            </form.AppField>
          )}
          {!price && !isExpense && commercialAccounts.length > 0 && (
            <form.AppField name="commercialAccountCode">
              {(field) => (
                <field.SelectField label={m.bk_prices_commercial()}>
                  {none}
                  {accountOptions(commercialAccounts)}
                </field.SelectField>
              )}
            </form.AppField>
          )}
          {!price && !isExpense && commercialAccountCode && (
            <form.AppField name="commercialVatRateBps">
              {(field) => (
                <field.SelectField label={m.bk_prices_commercial_vat()}>
                  {VAT_RATES.map((rate) => (
                    <NativeSelectOption key={rate} value={rate}>
                      {optionLabel(rate)}
                    </NativeSelectOption>
                  ))}
                </field.SelectField>
              )}
            </form.AppField>
          )}
        </MoreDetails>
        <form.AppForm>
          <form.SubmitButton>{editing ? m.dir_save() : m.bk_prices_new()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
