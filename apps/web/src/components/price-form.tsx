import { PRICE_USES } from "@capp/api/schemas";
import { formatCents, optionLabel, priceUseLabel } from "@capp/i18n/bookkeeping";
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
import { codeFrom } from "~/lib/codes.ts";
import type { Pickers, Price } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";
import { isRetired, type PriceUse, priceUse, useOf } from "~/lib/prices.ts";

type Federation = Pickers["federations"][number];

type ShareDraft = { partyId: string; name: string; amountCents: number | undefined };

const VAT_RATES = ["2200", "1000", "500", "400", "0"] as const;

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

const priceSchema = z
  .object({
    use: z.string(),
    /** The card, how many are on board, or who rents: whatever `use` says a price depends on. */
    condition: z.string(),
    defaultAccountCode: z.string(),
    payableAccountCode: z.string(),
    commercialAccountCode: z.string(),
    commercialVatRateBps: z.string(),
    name: z.string().trim().min(1).max(120),
    amount: z.number().int().positive(),
    validFrom: z.iso.date(),
    retiredOn: z.union([z.literal(""), z.iso.date()]),
    shares: sharesSchema,
    replace: z.boolean(),
  })
  .refine(sharesFit, { path: ["shares"] })
  // Without its card a price would be every card's.
  .refine(({ use, condition }) => use !== "card" || condition !== "", {
    path: ["condition"],
    error: () => m.validation_required(),
  })
  .refine(({ use, condition }) => use !== "outing" || /^([1-9]\d?)?$/.test(condition), {
    path: ["condition"],
    error: () => m.validation_range({ min: 1, max: 99 }),
  });

const RENTERS = ["member", "instructor", "non_member"] as const;

/** Where the money of a new price goes, before anyone says otherwise. */
const accountsOf = (
  use: PriceUse,
): Record<"defaultAccountCode" | "payableAccountCode" | "commercialAccountCode", string> => {
  const { defaultAccountCode, ...others } = PRICE_USES[use];
  return {
    defaultAccountCode,
    payableAccountCode: "payableAccountCode" in others ? others.payableAccountCode : "",
    commercialAccountCode: "commercialAccountCode" in others ? others.commercialAccountCode : "",
  };
};

/**
 * A new price, from scratch or copied from `price`; or, `editing`, that price itself. Its code is
 * made from its name, and what a price can do without is under "More details". Tags and conditions
 * of the club's own are not shown, and kept as they are.
 */
export function PriceForm({
  orgSlug,
  price,
  editing = false,
  uses,
  takenCodes,
  pickers,
  onDone,
}: {
  orgSlug: string;
  price: Price | undefined;
  editing?: boolean;
  /** What this club can have prices for. */
  uses: readonly PriceUse[];
  takenCodes: readonly string[];
  pickers: Pickers;
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const replaceId = useId();
  const isExpenseAccount = (code: string) => pickers.expenseAccounts.some((account) => account.code === code);
  const commercialAccounts = pickers.incomeAccounts.filter((account) => account.fiscalNature === "commercial");
  const firstUse = uses[0] ?? "card";
  const initialUse = price ? useOf(price) : firstUse;
  const conditionOf = (use: string | undefined) => (use ? priceUse(use).condition : undefined);
  const initialCondition = conditionOf(initialUse);

  const form = useAppForm({
    defaultValues: {
      use: (initialUse ?? "") as string,
      condition: (initialCondition && price?.conditions[initialCondition]) || "",
      ...accountsOf(firstUse),
      commercialVatRateBps: "2200",
      name: price?.name ?? "",
      amount: price?.grossAmountCents as number | undefined,
      // A copy starts today, unless the price it is taken from has yet to start.
      validFrom: price && (editing || price.validFrom > today()) ? price.validFrom : today(),
      retiredOn: (editing && price?.retiredOn) || "",
      shares: (price?.shares ?? []) as ShareDraft[],
      replace: price ? !isRetired(price) : false,
    },
    validators: { onChange: priceSchema },
    onSubmit: async ({ value }) => {
      const condition = conditionOf(value.use);
      const { [condition ?? ""]: _, ...others } = price?.conditions ?? {};
      const shown = {
        orgSlug,
        name: value.name,
        grossAmountCents: value.amount ?? 0,
        validFrom: value.validFrom,
        conditions: { ...others, ...(condition && value.condition ? { [condition]: value.condition } : {}) },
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
        const saved =
          editing && price
            ? await client.bookkeeping.updatePrice({ ...shown, code: price.code, retiredOn: value.retiredOn || null })
            : await client.bookkeeping.createPrice({
                ...shown,
                code: codeFrom(value.name, takenCodes),
                ...(price
                  ? { from: price.code, replace: value.replace }
                  : {
                      tags: [priceUse(value.use).tag],
                      defaultAccountCode: value.defaultAccountCode,
                      ...accounts,
                    }),
              });
        await refresh();
        toast.success(editing ? m.bk_prices_updated({ name: saved.name }) : m.bk_prices_added({ name: saved.name }));
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  const { use, amount, defaultAccountCode, commercialAccountCode } = useStore(form.store, (state) => state.values);
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  const isExpense = price ? use === "reimbursement" : isExpenseAccount(defaultAccountCode);
  const condition = conditionOf(use);

  const none = <NativeSelectOption value="">—</NativeSelectOption>;
  const accountOptions = (accounts: { code: string; name: string }[]) =>
    accounts.map((account) => (
      <NativeSelectOption key={account.code} value={account.code}>
        {account.name}
      </NativeSelectOption>
    ));

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        {!price && (
          <form.AppField
            name="use"
            listeners={{
              onChange: ({ value }) => {
                form.setFieldValue("condition", "");
                form.setFieldValue("shares", []);
                for (const [name, code] of Object.entries(accountsOf(value as PriceUse)))
                  form.setFieldValue(name as keyof ReturnType<typeof accountsOf>, code);
              },
            }}
          >
            {(field) => (
              <field.SelectField label={m.bk_prices_use()}>
                {uses.map((option) => (
                  <NativeSelectOption key={option} value={option}>
                    {priceUseLabel(option)}
                  </NativeSelectOption>
                ))}
              </field.SelectField>
            )}
          </form.AppField>
        )}
        {condition && (
          <form.AppField name="condition">
            {(field) =>
              condition === "headcount" ? (
                <field.TextField
                  label={m.bk_prices_headcount()}
                  description={m.bk_prices_headcount_hint()}
                  inputMode="numeric"
                />
              ) : (
                <field.SelectField label={condition === "cardType" ? m.bk_prices_card() : m.bk_prices_role()}>
                  <NativeSelectOption value="">
                    {condition === "cardType" ? m.bk_choose() : m.bk_prices_role_any()}
                  </NativeSelectOption>
                  {condition === "cardType"
                    ? pickers.cardTypes.map((card) => (
                        <NativeSelectOption key={card.code} value={card.code}>
                          {card.name}
                        </NativeSelectOption>
                      ))
                    : RENTERS.map((role) => (
                        <NativeSelectOption key={role} value={role}>
                          {optionLabel(role)}
                        </NativeSelectOption>
                      ))}
                </field.SelectField>
              )
            }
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
        {/* Where the money goes is already what the use says: here for the accountant who wants another. */}
        {!price && (
          <MoreDetails>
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
            {!isExpense && commercialAccounts.length > 0 && (
              <form.AppField name="commercialAccountCode">
                {(field) => (
                  <field.SelectField label={m.bk_prices_commercial()}>
                    {none}
                    {accountOptions(commercialAccounts)}
                  </field.SelectField>
                )}
              </form.AppField>
            )}
            {!isExpense && commercialAccountCode && (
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
        )}
        <form.AppForm>
          <form.SubmitButton>{editing ? m.dir_save() : m.bk_prices_new()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
