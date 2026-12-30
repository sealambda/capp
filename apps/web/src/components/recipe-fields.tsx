import { choosePrice, coursePrice, type Field } from "@capp/api/schemas";
import { fieldLabel, formatCents, optionLabel } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import {
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  // `Field` is the recipe's own word here, for what a form asks.
  Field as FieldRow,
  FieldSet,
} from "@capp/ui/components/field";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  Choice,
  chip,
  MoneyField,
  MoreDetails,
  type OpenItem,
  OpenItemLine,
  PartyPicker,
  TextInput,
} from "~/components/bookkeeping.tsx";
import type { RecordFormApi } from "~/components/recipe-form.tsx";
import { orpc } from "~/lib/orpc.ts";
import {
  type Allocation,
  askFor,
  defaults,
  type Fields,
  isEmpty,
  relevant,
  type Shared,
  tickedCents,
  type Values,
} from "~/lib/recipe-input.ts";

type FieldListProps = {
  form: RecordFormApi;
  fields: Fields;
  /** What the fields of this list hold: the form's values, or one row's. */
  values: Values;
  /** What comes before a field's name in the form: nothing, or `participants[0].`. */
  prefix: string;
  shared: Shared;
  /** Tuck the never-required fields behind "More details", so the common case is a short form. */
  collapseOptional?: boolean;
  amountShortcut?: ReactNode;
};

export function FieldList({ form, fields, values, prefix, shared, collapseOptional, amountShortcut }: FieldListProps) {
  // A special price is for officers to grant: nobody else is shown the field.
  // Hide a `course_variant` field when the chosen course has no configured variants.
  const shown = Object.entries(fields).filter(([, field]) => {
    if (!relevant(field, values)) return false;
    if (!shared.officer && field.type === "money" && field.override) return false;
    if (field.type === "course_variant") {
      const courseId = values[field.course];
      const course = typeof courseId === "string" ? shared.pickers.courses.find((c) => c.id === courseId) : undefined;
      if (!course || course.variants.length === 0) return false;
    }
    return true;
  });
  const extra = ([, field]: [string, Field]) =>
    Boolean(collapseOptional && field.optional && !field.prominent && field.type !== "allocations");
  const [open] = useState(() => shown.filter(extra).some(([name]) => !isEmpty(values[name])));
  const render = ([name, field]: [string, Field]) => (
    <FieldInput
      key={name}
      form={form}
      name={name}
      field={field}
      values={values}
      path={`${prefix}${name}`}
      shared={shared}
    >
      {name === "amountCents" ? amountShortcut : null}
    </FieldInput>
  );
  return (
    <>
      {shown.filter((entry) => !extra(entry)).map(render)}
      {shown.some(extra) && <MoreDetails defaultOpen={open}>{shown.filter(extra).map(render)}</MoreDetails>}
    </>
  );
}

function FieldInput({
  form,
  name,
  field,
  values,
  path,
  shared,
  children,
}: {
  form: RecordFormApi;
  name: string;
  field: Field;
  /** The values beside this field: what its open items are read against. */
  values: Values;
  /** The field's name in the form: `date`, `participants[0].party`. */
  path: string;
  shared: Shared;
  children?: ReactNode;
}) {
  const { orgSlug, pickers, prices } = shared;
  const id = useId();
  const label = fieldLabel(name);
  const named = (rows: { code: string; name: string }[]) => rows.map((row) => ({ value: row.code, label: row.name }));

  return (
    <form.Field name={path}>
      {(bound) => {
        const value: unknown = bound.state.value;
        const invalid = shared.attempted && !bound.state.meta.isValid;
        const text = typeof value === "string" ? value : undefined;
        const set = (next: unknown) => bound.handleChange(next);
        // Tapping the chosen chip of an optional field clears it.
        const choice = (options: ComponentProps<typeof Choice>["options"]) => (
          <Choice
            label={label}
            options={options}
            value={text}
            invalid={invalid}
            onChange={(next) => set(field.optional && next === value ? undefined : next)}
          />
        );

        let control: ReactNode;
        switch (field.type) {
          case "date":
            control = (
              <TextInput
                label={label}
                type="date"
                value={text ?? ""}
                aria-invalid={invalid || undefined}
                onChange={(event) => set(event.target.value)}
              />
            );
            break;
          case "party":
            control =
              field.tag === "federation" ? (
                choice(pickers.federations.map((party) => ({ value: party.id, label: party.displayName })))
              ) : (
                <PartyPicker
                  orgSlug={orgSlug}
                  label={label}
                  tag={field.tag}
                  value={text}
                  onChange={set}
                  canAdd={!field.tag || ((field.tag === "supplier" || field.tag === "customer") && shared.officer)}
                  invalid={invalid}
                />
              );
            break;
          case "boat":
            control = choice(pickers.boats.map((boat) => ({ value: boat.id, label: boat.name })));
            break;
          case "course": {
            const chosen = pickers.courses.find((course) => course.id === text);
            const variant = typeof values.variant === "string" ? values.variant : undefined;
            const costs = chosen && coursePrice(prices, chosen, { variant }).amountCents;
            control = (
              <>
                {choice(pickers.courses.map((course) => ({ value: course.id, label: course.name })))}
                {costs !== undefined && (
                  <FieldDescription>{m.bk_course_instance_price_hint({ amount: formatCents(costs) })}</FieldDescription>
                )}
              </>
            );
            break;
          }
          case "course_variant": {
            const courseId = values[field.course];
            const course = typeof courseId === "string" ? pickers.courses.find((c) => c.id === courseId) : undefined;
            control = choice(
              (course?.variants ?? []).map(({ code, name: variant }) => {
                const costs = course && coursePrice(prices, course, { variant: code }).amountCents;
                return { value: code, label: variant, hint: costs === undefined ? undefined : formatCents(costs) };
              }),
            );
            break;
          }
          case "account": {
            const accounts = !field.accountType
              ? pickers.allAccounts
              : field.accountType === "expense"
                ? pickers.expenseAccounts
                : pickers.incomeAccounts;
            control = choice(
              named(accounts.filter((account) => !field.fiscalNature || account.fiscalNature === field.fiscalNature)),
            );
            break;
          }
          case "enum": {
            const { price } = field;
            const priceOf = (option: string) =>
              price && choosePrice(prices, { tag: price.tag, facts: { [price.condition]: option } });
            control = choice(
              field.options.map((option) => {
                const offer = priceOf(option);
                return {
                  value: option,
                  label: optionLabel(option),
                  hint: offer && formatCents(offer.grossAmountCents),
                };
              }),
            );
            break;
          }
          case "cards": {
            const selected = Array.isArray(value) ? (value as string[]) : [];
            const { price } = field;
            const priceOf = (code: string) =>
              choosePrice(prices, { tag: price.tag, facts: { [price.condition]: code } });
            const totalCents = selected.reduce((sum, code) => sum + (priceOf(code)?.grossAmountCents ?? 0), 0);
            control = (
              <FieldRow data-invalid={invalid || undefined}>
                <FieldLabel id={id}>{label}</FieldLabel>
                <ToggleGroup
                  multiple
                  aria-labelledby={id}
                  variant="outline"
                  className="w-full flex-wrap"
                  value={selected}
                  onValueChange={(next) => set(next)}
                >
                  {pickers.cardTypes.flatMap(({ code, name: card, active }) => {
                    if (!active) return [];
                    const offer = priceOf(code);
                    return (
                      <ToggleGroupItem key={code} value={code} className={chip} aria-invalid={invalid || undefined}>
                        {card}
                        {offer && (
                          <span className="font-normal text-muted-foreground">
                            {formatCents(offer.grossAmountCents)}
                          </span>
                        )}
                      </ToggleGroupItem>
                    );
                  })}
                </ToggleGroup>
                {totalCents > 0 && (
                  <FieldDescription>{m.bk_cards_total({ amount: formatCents(totalCents) })}</FieldDescription>
                )}
              </FieldRow>
            );
            break;
          }
          case "price":
            control = choice(
              prices
                .filter((price) => price.tags.includes(field.tag))
                .map((price) => ({
                  value: price.code,
                  label: price.name,
                  hint: formatCents(price.grossAmountCents),
                })),
            );
            break;
          case "money": {
            const defaultReimbursement =
              name === "reimbursementOverride" && typeof values.reimbursement === "string"
                ? prices.find((price) => price.code === values.reimbursement)?.grossAmountCents
                : undefined;
            control = (
              <MoneyField
                label={label}
                value={typeof value === "number" ? value : undefined}
                onChange={set}
                invalid={invalid}
              >
                {defaultReimbursement !== undefined && (
                  <FieldDescription>
                    {m.bk_field_reimbursement_override_hint({ amount: formatCents(defaultReimbursement) })}
                  </FieldDescription>
                )}
                {children}
              </MoneyField>
            );
            break;
          }
          case "int":
            control = (
              <TextInput
                label={label}
                type="number"
                inputMode="numeric"
                min={field.min}
                max={field.max}
                value={typeof value === "number" ? value : ""}
                aria-invalid={invalid || undefined}
                onChange={(event) => set(event.target.value === "" ? undefined : Number(event.target.value))}
              />
            );
            break;
          case "boolean":
            if (name === "included") {
              control = (
                <IncludedOuting
                  orgSlug={orgSlug}
                  label={label}
                  partyId={values.party as string | undefined}
                  value={value as boolean | undefined}
                  onChange={set}
                />
              );
              break;
            }
            control = (
              <FieldLabel htmlFor={id}>
                <FieldRow orientation="horizontal">
                  <Checkbox id={id} checked={value === true} onCheckedChange={(checked) => set(checked)} />
                  {label}
                </FieldRow>
              </FieldLabel>
            );
            break;
          case "text":
            if (name === "creditBucket") {
              control = (
                <CreditBucketField
                  orgSlug={orgSlug}
                  label={label}
                  partyId={values.party as string | undefined}
                  value={value as string | undefined}
                  onChange={set}
                />
              );
              break;
            }
            control = (
              <TextInput
                label={label}
                value={text ?? ""}
                aria-invalid={invalid || undefined}
                onChange={(event) => set(event.target.value)}
              />
            );
            break;
          case "payer": {
            const payer = (value ?? {}) as { name?: string; taxCode?: string };
            control = (
              <>
                <TextInput
                  label={m.bk_payer_name()}
                  value={payer.name ?? ""}
                  onChange={(event) => set({ ...payer, name: event.target.value })}
                />
                <TextInput
                  label={m.bk_payer_tax_code()}
                  value={payer.taxCode ?? ""}
                  autoCapitalize="characters"
                  onChange={(event) => set({ ...payer, taxCode: event.target.value })}
                />
              </>
            );
            break;
          }
          case "allocations": {
            const ticked = (value ?? []) as Allocation[];
            control = (
              <OpenItemsField
                orgSlug={orgSlug}
                label={label}
                partyId={values[field.party] as string | undefined}
                direction={field.direction}
                controlAccount={field.controlAccount}
                selected={ticked.map((allocation) => allocation.openItemId)}
                // What must be settled, or is being paid for, starts ticked; an optional offset does not.
                preselect={!field.startEmpty && (!field.optional || shared.hasAmount)}
                onChange={(items) => set(items.map((item) => ({ openItemId: item.id, amountCents: item.openCents })))}
                invalid={invalid}
              />
            );
            // Show two-way netting summary whenever AR netting items are ticked.
            if (name === "arNettingAllocations" && ticked.length > 0) {
              const ap = tickedCents(values.apAllocations);
              const ar = tickedCents(ticked);
              const netted = Math.min(ap, ar);
              control = (
                <>
                  {control}
                  <FieldDescription className="flex flex-wrap gap-x-3">
                    <span>{m.bk_netted_total({ amount: formatCents(netted) })}</span>
                    {ar > ap && <span>{m.bk_net_to_collect({ amount: formatCents(ar - ap) })}</span>}
                    {ap > ar && <span>{m.bk_net_to_pay({ amount: formatCents(ap - ar) })}</span>}
                  </FieldDescription>
                </>
              );
            }
            break;
          }
          case "open_items":
            control = (
              <OpenItemsField
                orgSlug={orgSlug}
                label={label}
                partyId={values[field.party] as string | undefined}
                direction="receivable"
                selected={(value ?? []) as string[]}
                preselect={false}
                onChange={(items) => set(items.map((item) => item.id))}
                invalid={invalid}
              />
            );
            break;
          case "list": {
            const rows = (value ?? []) as Values[];
            control = (
              <FieldSet>
                <FieldLegend>{label}</FieldLegend>
                {rows.map((row, index) => (
                  // Rows have no identity of their own: the index is their key.
                  <Card key={index} role="group" aria-label={`${label} ${index + 1}`}>
                    <CardContent>
                      <FieldGroup>
                        <FieldList
                          form={form}
                          fields={field.fields}
                          values={row}
                          prefix={`${path}[${index}].`}
                          shared={shared}
                        />
                        {rows.length > field.min && (
                          <Button
                            type="button"
                            variant="ghost"
                            className="w-auto self-start text-muted-foreground"
                            onClick={() => set(rows.filter((_, at) => at !== index))}
                          >
                            <Trash2 aria-hidden /> {m.bk_remove_row()}
                          </Button>
                        )}
                      </FieldGroup>
                    </CardContent>
                  </Card>
                ))}
                {rows.length < field.max && (
                  <Button type="button" variant="outline" onClick={() => set([...rows, defaults(field.fields)])}>
                    <Plus aria-hidden /> {m.bk_add_row()}
                  </Button>
                )}
              </FieldSet>
            );
            break;
          }
        }
        return (
          <div className="flex flex-col gap-2">
            {control}
            {invalid && <FieldError>{askFor(field)}</FieldError>}
          </div>
        );
      }}
    </form.Field>
  );
}

/** Picker for a participant's available outing credit buckets (`nytec`, `clochard`, `vela`, ...). */
function CreditBucketField({
  orgSlug,
  label,
  partyId,
  value,
  onChange,
}: {
  orgSlug: string;
  label: string;
  partyId: string | undefined;
  value: string | undefined;
  onChange: (bucket: string | undefined) => void;
}) {
  const { data: balances } = useQuery({
    ...orpc.courses.outingBalances.queryOptions({
      input: { orgSlug, partyIds: partyId ? [partyId] : [] },
    }),
    enabled: Boolean(partyId),
  });
  const available = (partyId ? (balances?.[partyId] ?? []) : []).filter((entry) => entry.remaining > 0);
  if (!partyId || (available.length === 0 && !value)) return null;
  const options = [
    { value: "", label: m.bk_credit_pay_outing() },
    ...available.map((entry) => ({ value: entry.bucket, label: `${entry.bucket} (${entry.remaining})` })),
    ...(value && !available.some((entry) => entry.bucket === value) ? [{ value, label: value }] : []),
  ];
  return (
    <Choice label={label} value={value ?? ""} options={options} onChange={(next) => onChange(next || undefined)} />
  );
}

/** Whether someone comes along on an outing their course paid for: asked, and ticked, only while they have one left. */
function IncludedOuting({
  orgSlug,
  label,
  partyId,
  value,
  onChange,
}: {
  orgSlug: string;
  label: string;
  partyId: string | undefined;
  value: boolean | undefined;
  onChange: (included: boolean | undefined) => void;
}) {
  const id = useId();
  const { data: left } = useQuery({
    ...orpc.courses.outingsLeft.queryOptions({ input: { orgSlug, partyId: partyId ?? "" } }),
    enabled: Boolean(partyId),
  });
  // Proposed while unanswered: a draft keeps its answer, and so does a row that moves up when the one
  // above goes. Changing the person clears it first, as the picker empties before the next is chosen.
  useEffect(() => {
    if (!partyId && value !== undefined) onChange(undefined);
    else if (partyId && value === undefined && left !== undefined) onChange(left > 0);
  });
  if (!partyId || (!left && !value)) return null;
  return (
    <FieldLabel htmlFor={id}>
      <FieldRow orientation="horizontal">
        <Checkbox id={id} checked={value === true} onCheckedChange={onChange} />
        <FieldContent>
          {label}
          {left !== undefined && <FieldDescription>{m.crs_outings_left({ count: left })}</FieldDescription>}
        </FieldContent>
      </FieldRow>
    </FieldLabel>
  );
}

/** What a person still owes (or is owed), to tick. */
function OpenItemsField({
  orgSlug,
  label,
  partyId,
  direction,
  controlAccount,
  selected,
  preselect,
  onChange,
  invalid,
}: {
  orgSlug: string;
  label: string;
  partyId: string | undefined;
  direction: "receivable" | "payable";
  controlAccount?: string | undefined;
  selected: string[];
  preselect: boolean;
  onChange: (items: OpenItem[]) => void;
  invalid: boolean;
}) {
  const id = useId();
  const { data, isError } = useQuery({
    ...orpc.bookkeeping.openItems.queryOptions({ input: { orgSlug, partyId: partyId ?? "", direction } }),
    enabled: Boolean(partyId),
    retry: false,
  });
  const items = data?.filter((item) => !controlAccount || item.controlAccountCode === controlAccount);

  // Ticked once, when a person's list first arrives; a background refetch must not undo the
  // user's own ticks, and a reopened draft keeps what it had.
  const offeredFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!items || offeredFor.current === partyId) return;
    offeredFor.current = partyId;
    if (preselect && selected.length === 0 && items.length > 0) onChange(items);
  });

  // An instructor drafting a payment may not see what the member owes: the secretary settles it.
  if (isError) return null;
  return (
    <FieldSet className="gap-2" aria-invalid={invalid || undefined}>
      <FieldLegend>{label}</FieldLegend>
      {!partyId ? (
        <FieldDescription>{m.bk_choose_party_first()}</FieldDescription>
      ) : items?.length === 0 ? (
        <FieldDescription>{m.bk_nothing_open()}</FieldDescription>
      ) : (
        items?.map((item) => (
          <FieldLabel key={item.id} htmlFor={`${id}-${item.id}`}>
            <FieldRow orientation="horizontal">
              <Checkbox
                id={`${id}-${item.id}`}
                checked={selected.includes(item.id)}
                onCheckedChange={(checked) =>
                  onChange(items.filter((other) => (other.id === item.id ? checked : selected.includes(other.id))))
                }
              />
              <OpenItemLine item={item} />
            </FieldRow>
          </FieldLabel>
        ))
      )}
    </FieldSet>
  );
}
