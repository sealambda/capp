import type { AppRouterClient } from "@capp/api";
import { choosePrice, type Field, holds, inForce } from "@capp/api/schemas";
import {
  fieldLabel,
  formatCents,
  optionLabel,
  recipeHint,
  recipeTitle,
  summarizeOperation,
} from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@capp/ui/components/collapsible";
import {
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  // `Field` is the recipe's own word here, for what a form asks.
  Field as FieldRow,
  FieldSet,
} from "@capp/ui/components/field";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { useStore } from "@tanstack/react-form";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  CancelLink,
  Choice,
  chip,
  MoneyField,
  type OpenItem,
  OpenItemLine,
  PageHeader,
  PartyPicker,
  RouteError,
  row,
  showError,
  showWarnings,
  TextInput,
  thisYear,
  today,
  useRefreshBooks,
  warningMessage,
} from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { ManualJournalForm } from "~/components/manual-journal-form.tsx";
import { allocateInOrder } from "~/lib/money.ts";
import { client, orpc } from "~/lib/orpc.ts";

// One form for every recipe: it is built from the same field metadata the server validates with,
// so a recipe added in `@capp/core` gets its form without a line of UI.

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/new/$recipeId")({
  /** `draft`: reopen a draft in its form. `party`: start with this person already chosen. */
  validateSearch: z.object({ draft: z.string().optional(), party: z.string().optional() }),
  loaderDeps: ({ search }) => ({ draft: search.draft }),
  loader: async ({ context: { queryClient }, params: { orgSlug }, deps }) => {
    await Promise.all([
      queryClient.ensureQueryData(orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } })),
      queryClient.ensureQueryData(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } })),
      queryClient.ensureQueryData(orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } })),
      deps.draft &&
        queryClient.ensureQueryData(orpc.bookkeeping.getOperation.queryOptions({ input: { orgSlug, id: deps.draft } })),
    ]);
  },
  errorComponent: RouteError,
  component: RecordPage,
});

type Values = Record<string, unknown>;
type Fields = Record<string, Field>;
type Catalog = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listRecipes"]>>;
type Recipe = Catalog["recipes"][number];
type Pickers = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>;
type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];
type Allocation = { openItemId: string; amountCents: number };
type Shared = {
  orgSlug: string;
  catalog: Catalog;
  pickers: Pickers;
  /** The prices in force on the operation's date. */
  prices: Price[];
  officer: boolean;
  /** The recipe asks for an amount of money, which its ticked open items then share. */
  hasAmount: boolean;
  /** Recording was tried: from then on a required field left empty says so. */
  attempted: boolean;
  /** Prior enrolments in the selected course, shown as a hint under the price picker. */
  priorEnrollments?: number | undefined;
};

const relevant = (field: Field, values: Values) => !field.when || holds(field.when, (path) => values[path]);
const isEmpty = (value: unknown) => value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

function defaults(fields: Fields): Values {
  const values: Values = {};
  for (const [name, field] of Object.entries(fields)) {
    // An optional date (a due date) or number stays empty until someone fills it.
    if (field.type === "date" && !field.optional) values[name] = today();
    else if (field.type === "boolean") values[name] = false;
    // The only whole number a recipe asks for is a season year.
    else if (field.type === "int" && !field.optional) values[name] = thisYear();
    else if (field.type === "money" && field.allowZero) values[name] = 0;
    else if (field.type === "list") values[name] = Array.from({ length: field.min }, () => defaults(field.fields));
  }
  return values;
}

const tickedCents = (allocations: unknown) =>
  Array.isArray(allocations)
    ? (allocations as Allocation[]).reduce((sum, allocation) => sum + allocation.amountCents, 0)
    : 0;

/** The items whose total the recipe's amount follows. */
const itemsField = (fields: Fields) =>
  Object.entries(fields).find(([, field]) => field.type === "allocations")?.[0] ?? "";

/** What a required field left empty asks for, by its kind: the thing to do, where "required" only names the problem. */
const askFor = (field: Field) => {
  switch (field.type) {
    case "date":
      return m.bk_missing_date();
    case "money":
      return m.bk_missing_amount();
    case "party":
      return m.bk_missing_person();
    case "multi_enum":
    case "allocations":
    case "open_items":
      return m.bk_missing_some();
    case "boat":
    case "course":
    case "account":
    case "enum":
    case "price":
      return m.bk_missing_choice();
    default:
      return m.validation_required();
  }
};

/** The required fields still empty, by the name the form knows them by: `date`, `participants[0].party`. */
function missing(fields: Fields, values: Values, prefix = ""): string[] {
  return Object.entries(fields).flatMap(([name, field]) => {
    const value = values[name];
    if (!relevant(field, values)) return [];
    if (field.type === "list") {
      const rows = Array.isArray(value) ? (value as Values[]) : [];
      return rows.flatMap((row, index) => missing(field.fields, row, `${prefix}${name}[${index}].`));
    }
    const required = !field.optional && (!field.requiredWhen || holds(field.requiredWhen, (path) => values[path]));
    const blank = isEmpty(value) || (field.type === "money" && !field.allowZero && value === 0);
    return required && blank ? [`${prefix}${name}`] : [];
  });
}

/** Form state → recipe input: irrelevant and empty fields are left out, as the schema expects. */
function clean(fields: Fields, values: Values): Values {
  const input: Values = {};
  for (const [name, field] of Object.entries(fields)) {
    const value = values[name];
    if (!relevant(field, values) || isEmpty(value)) continue;
    if (field.type === "list") {
      input[name] = (value as Values[]).map((row) => clean(field.fields, row));
    } else if (field.type === "payer") {
      const { name: payer = "", taxCode = "" } = value as { name?: string; taxCode?: string };
      if (payer.trim()) input[name] = { name: payer.trim(), ...(taxCode.trim() ? { taxCode: taxCode.trim() } : {}) };
    } else if (field.type === "allocations") {
      // With an amount typed, it is spread over the ticked items in order; whatever is left stays
      // as credit. Nothing ticked is sent as nothing: the server then settles oldest first.
      const budget = typeof values.amountCents === "number" ? values.amountCents : Number.POSITIVE_INFINITY;
      // A netting never takes more than what is being paid. Cut here, on the way out, and not in
      // the form: there the ticks keep their whole amount, whichever side was ticked first.
      const cap = field.cap ? tickedCents(values[field.cap]) : Number.POSITIVE_INFINITY;
      const allocations = allocateInOrder(value as Allocation[], Math.min(budget, cap));
      if (allocations.length > 0) input[name] = allocations;
    } else {
      input[name] = typeof value === "string" ? value.trim() : value;
    }
  }
  return input;
}

function RecordPage() {
  const { orgSlug, recipeId } = Route.useParams();
  const search = Route.useSearch();
  const { organization } = Route.useRouteContext();
  const { data: catalog } = useSuspenseQuery(orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } }));
  const { data: pickers } = useSuspenseQuery(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }));
  const { data: prices } = useSuspenseQuery(orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } }));
  const draft = useQuery({
    ...orpc.bookkeeping.getOperation.queryOptions({ input: { orgSlug, id: search.draft ?? "" } }),
    enabled: Boolean(search.draft),
  });
  const recipe = catalog.recipes.find((candidate) => candidate.recipeId === recipeId && candidate.access !== "none");

  if (!recipe) {
    return <PageHeader title={recipeTitle(recipeId)} description={m.bk_unknown_recipe()} />;
  }
  if (search.draft && !draft.data) return <PageHeader title={recipeTitle(recipeId)} />;

  if (recipeId === "scrittura_manuale") {
    return (
      <>
        <PageHeader title={recipeTitle(recipeId)} description={recipeHint(recipeId)} />
        <ManualJournalForm
          key={search.draft ?? recipeId}
          orgSlug={orgSlug}
          pickers={pickers}
          access={recipe.access === "draft" ? "draft" : "post"}
          initial={draft.data?.input}
          draftId={search.draft}
        />
      </>
    );
  }

  // Who the form starts with: the instructor logging their own outing, or the person whose
  // statement the form was opened from.
  const initial = defaults(recipe.fields);
  for (const [name, field] of Object.entries(recipe.fields)) {
    if (field.type === "party" && field.tag && pickers.self?.tags.includes(field.tag)) initial[name] = pickers.self.id;
  }
  const first = Object.entries(recipe.fields).find(([, field]) => field.type === "party");
  if (search.party && first) initial[first[0]] = search.party;

  return (
    <>
      <PageHeader title={recipeTitle(recipeId)} description={recipeHint(recipeId)} />
      <RecordForm
        key={search.draft ?? recipeId}
        recipe={recipe}
        initial={{ ...initial, ...draft.data?.input }}
        draftId={search.draft}
        shared={{
          orgSlug,
          catalog,
          pickers,
          prices,
          officer: organization.role === "owner" || organization.role === "admin",
          hasAmount: "amountCents" in recipe.fields,
        }}
      />
    </>
  );
}

/**
 * The form of a recipe. What a field holds is whatever its recipe says, so fields are bound by
 * name, and the rules between them are the form's listener.
 */
function useRecordForm({
  recipe,
  initial,
  hasAmount,
  pickers,
  prices,
  onSubmit,
}: {
  recipe: Recipe;
  initial: Values;
  hasAmount: boolean;
  pickers: Pickers;
  prices: Price[];
  onSubmit: (values: Values) => Promise<void>;
}) {
  // What was ticked before the change at hand: the amount follows the ticks while it still equals it.
  const items = itemsField(recipe.fields);
  const tickedBefore = useRef(tickedCents(initial[items]));
  return useAppForm({
    defaultValues: initial,
    validators: {
      onChange: ({ value }) => {
        const gaps = missing(recipe.fields, value);
        if (gaps.length === 0) return undefined;
        return { fields: Object.fromEntries(gaps.map((path) => [path, m.validation_required()])) };
      },
    },
    listeners: {
      onChange: ({ formApi, fieldApi }) => {
        const next = { ...formApi.state.values };
        const put = (name: string, value: unknown) => {
          next[name] = value;
          formApi.setFieldValue(name, value, { dontRunListeners: true });
        };
        // Open items belong to a person: choosing someone else empties what was ticked.
        for (const [other, field] of Object.entries(recipe.fields)) {
          if ((field.type === "allocations" || field.type === "open_items") && field.party === fieldApi.name)
            put(other, undefined);
        }
        // Selecting a course prefills its template/instance default price and clears track if not Patente.
        if (recipe.recipeId === "iscrizione_corso_patente" && fieldApi.name === "course") {
          const course = pickers.courses.find((candidate) => candidate.id === next.course);
          if (course) {
            if (course.templateKind !== "patente") {
              put("track", undefined);
              if (course.defaultPriceCode) put("price", course.defaultPriceCode);
            } else {
              put("price", undefined);
            }
          }
        }
        // Selecting a Patente track auto-picks its matching patente price code.
        if (recipe.recipeId === "iscrizione_corso_patente" && fieldApi.name === "track") {
          const date = typeof next.date === "string" && next.date ? next.date : today();
          const track = typeof next.track === "string" ? next.track : undefined;
          const match = track
            ? choosePrice(
                prices.filter((price) => inForce(price, date)),
                { tag: "patente", facts: { track } },
              )
            : undefined;
          put("price", match?.code);
        }
        // The amount follows what is ticked, until someone types an amount of their own.
        const ticked = tickedCents(next[items]);
        const follows = next.amountCents === undefined || next.amountCents === tickedBefore.current;
        if (fieldApi.name === items && hasAmount && follows) put("amountCents", ticked || undefined);
        tickedBefore.current = ticked;
      },
    },
    onSubmit: ({ value }) => onSubmit(value),
  });
}
type RecordFormApi = ReturnType<typeof useRecordForm>;

function RecordForm({
  recipe,
  initial,
  draftId,
  shared,
}: {
  recipe: Recipe;
  initial: Values;
  draftId: string | undefined;
  shared: Omit<Shared, "attempted">;
}) {
  const { orgSlug, catalog } = shared;
  const navigate = useNavigate();
  const refresh = useRefreshBooks();
  // One key for the life of this form: a double tap or a retry on a weak signal records once.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const form = useRecordForm({
    recipe,
    initial,
    hasAmount: shared.hasAmount,
    pickers: shared.pickers,
    prices: shared.prices,
    onSubmit: async (values) => {
      try {
        const { operation, warnings } = await client.bookkeeping.submitOperation({
          orgSlug,
          recipeId: recipe.recipeId,
          input: clean(recipe.fields, values),
          idempotencyKey,
        });
        // "Edit" on a draft is: record the corrected one, drop the old one.
        if (draftId) await client.bookkeeping.discardDraft({ orgSlug, id: draftId });
        await refresh();
        // The next one is a tap away: an instructor back from the water has several outings to log.
        // shortcut: the offer lasts as long as the toast, give it a place on the page if people miss it.
        toast.success(operation.status === "draft" ? m.bk_saved_draft() : summarizeOperation(operation.summary), {
          duration: 10_000,
          action: {
            label: m.bk_record_another(),
            onClick: () =>
              void navigate({
                to: "/org/$orgSlug/bookkeeping/new/$recipeId",
                params: { orgSlug, recipeId: recipe.recipeId },
              }),
          },
        });
        showWarnings(warnings);
        await (operation.status === "draft"
          ? navigate({ to: "/org/$orgSlug/bookkeeping/inbox", params: { orgSlug } })
          : navigate({ to: "/org/$orgSlug/bookkeeping/operations/$opId", params: { orgSlug, opId: operation.id } }));
      } catch (error) {
        showError(error);
      }
    },
  });
  const values = useStore(form.store, (state) => state.values);
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  const date = typeof values.date === "string" && values.date ? values.date : today();
  const prices = shared.prices.filter((price) => inForce(price, date));

  // For courses with day-tier pricing (`*-G1` vs `*-G4`), count prior enrolments and suggest the right tier.
  const enrolMember =
    recipe.recipeId === "iscrizione_corso_patente" && typeof values.member === "string" ? values.member : "";
  const enrolCourse =
    recipe.recipeId === "iscrizione_corso_patente" && typeof values.course === "string" ? values.course : "";
  const profileQuery = useQuery({
    ...orpc.directory.getPartyProfile.queryOptions({ input: { orgSlug, id: enrolMember } }),
    enabled: Boolean(enrolMember && enrolCourse),
  });
  const priorEnrollments =
    enrolCourse && profileQuery.data
      ? profileQuery.data.enrollments.filter((entry) => entry.courseId === enrolCourse).length
      : undefined;
  const autoTierFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!enrolMember || !enrolCourse || priorEnrollments === undefined) return;
    const pairKey = `${enrolMember}:${enrolCourse}`;
    if (autoTierFor.current === pairKey) return;
    const course = shared.pickers.courses.find((candidate) => candidate.id === enrolCourse);
    const stem = course?.defaultPriceCode?.replace(/-G\d+$/, "");
    if (!stem) return;
    const g1 = prices.find((price) => price.tags.includes("corso") && price.code === `${stem}-G1`);
    const g4 = prices.find((price) => price.tags.includes("corso") && price.code === `${stem}-G4`);
    if (!g1 || !g4) return;
    autoTierFor.current = pairKey;
    const current = values.price;
    if (current === undefined || current === g1.code || current === g4.code) {
      form.setFieldValue("price", priorEnrollments >= 3 ? g4.code : g1.code, { dontRunListeners: true });
    }
  }, [enrolMember, enrolCourse, priorEnrollments, prices, shared.pickers.courses, values.price, form]);

  // One tap fills the amount with what is in the cash box, or brings it back to what is ticked.
  const ticked = tickedCents(values[itemsField(recipe.fields)]);
  const cashBox = recipe.recipeId === "versamento_cassa_banca" ? (catalog.cashBoxCents ?? 0) : 0;
  const shortcut =
    cashBox > 0
      ? { cents: cashBox, label: m.bk_whole_cash_box({ amount: formatCents(cashBox) }) }
      : ticked > 0
        ? { cents: ticked, label: m.bk_selected_total({ amount: formatCents(ticked) }) }
        : null;

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <FieldList
          form={form}
          fields={recipe.fields}
          values={values}
          prefix=""
          shared={{ ...shared, prices, attempted, priorEnrollments }}
          collapseOptional
          amountShortcut={
            shortcut && (
              <Button
                type="button"
                variant="secondary"
                className="w-auto self-start"
                onClick={() => form.setFieldValue("amountCents", shortcut.cents)}
              >
                {shortcut.label}
              </Button>
            )
          }
        />
        {/* On a phone the button stays in reach under a long form: a bar across the page's own padding.
            What it is about to record rides with it, so the sentence is read wherever the tap happens;
            on a short screen the bar scrolls and never takes more than half of it. */}
        <div className="sticky bottom-0 -mx-4 grid max-h-[50dvh] gap-3 overflow-y-auto border-t bg-background px-4 py-3 md:static md:mx-0 md:max-h-none md:border-0 md:p-0">
          <Preview orgSlug={orgSlug} recipe={recipe} values={values} />
          <div className="flex gap-2">
            <CancelLink orgSlug={orgSlug} draft={Boolean(draftId)} />
            <form.AppForm>
              <form.SubmitButton size="lg" className="flex-1">
                {recipe.access === "draft" ? m.bk_submit_draft() : m.bk_record()}
              </form.SubmitButton>
            </form.AppForm>
          </div>
        </div>
      </FieldGroup>
    </form>
  );
}

/**
 * What the button is about to write, in the sentence the history will show. The server says it,
 * since it knows the prices: asked once nothing required is missing and the form has been still
 * for a moment. A refusal shows nothing here; the button's own answer explains it.
 */
function Preview({ orgSlug, recipe, values }: { orgSlug: string; recipe: Recipe; values: Values }) {
  const [settled, setSettled] = useState(values);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(values), 400);
    return () => clearTimeout(timer);
  }, [values]);
  const ready = missing(recipe.fields, settled).length === 0;
  const preview = useQuery({
    ...orpc.bookkeeping.previewOperation.queryOptions({
      input: { orgSlug, recipeId: recipe.recipeId, input: clean(recipe.fields, settled) },
    }),
    enabled: ready,
    placeholderData: keepPreviousData,
    retry: false,
  });
  if (!ready || !preview.data) return null;
  // While a change is on its way to the server, the sentence shown is still the one before it.
  const stale = settled !== values || preview.isPlaceholderData;
  return (
    <Item variant="muted" role="status" aria-busy={stale} className={stale ? "opacity-60" : undefined}>
      <ItemContent>
        <ItemDescription>{recipe.access === "draft" ? m.bk_preview_draft() : m.bk_preview_record()}</ItemDescription>
        <ItemTitle className={row}>{summarizeOperation(preview.data.summary)}</ItemTitle>
        {preview.data.warnings.map((warning) => (
          <ItemDescription key={warning} className="line-clamp-none font-medium text-foreground">
            {warningMessage(warning)}
          </ItemDescription>
        ))}
      </ItemContent>
    </Item>
  );
}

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

function FieldList({ form, fields, values, prefix, shared, collapseOptional, amountShortcut }: FieldListProps) {
  // A special price is for officers to grant: nobody else is shown the field.
  // Hide the `track` field when enrolling in a non-Patente course.
  const selectedCourse =
    typeof values.course === "string"
      ? shared.pickers.courses.find((course) => course.id === values.course)
      : undefined;
  const shown = Object.entries(fields).filter(([name, field]) => {
    if (!relevant(field, values)) return false;
    if (!shared.officer && field.type === "money" && field.override) return false;
    if (name === "track" && selectedCourse && selectedCourse.templateKind !== "patente") return false;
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
      {shown.some(extra) && (
        <Collapsible defaultOpen={open}>
          <CollapsibleTrigger render={<Button type="button" variant="outline" className="w-full justify-between" />}>
            {m.bk_more_details()}
            <ChevronDown className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <FieldGroup className="pt-4">{shown.filter(extra).map(render)}</FieldGroup>
          </CollapsibleContent>
        </Collapsible>
      )}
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
            control = (
              <>
                {choice(pickers.courses.map((course) => ({ value: course.id, label: course.name })))}
                {chosen?.defaultPriceCents && (
                  <FieldDescription>
                    {m.bk_course_instance_price_hint({ amount: formatCents(chosen.defaultPriceCents) })}
                  </FieldDescription>
                )}
              </>
            );
            break;
          }
          case "account": {
            const accounts = field.accountType === "expense" ? pickers.expenseAccounts : pickers.incomeAccounts;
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
          case "multi_enum": {
            const selected = Array.isArray(value) ? (value as string[]) : [];
            const { price } = field;
            const priceOf = (option: string) =>
              price && choosePrice(prices, { tag: price.tag, facts: { [price.condition]: option } });
            const totalCents = selected.reduce((sum, option) => sum + (priceOf(option)?.grossAmountCents ?? 0), 0);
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
                  {field.options.map((option) => {
                    const offer = priceOf(option);
                    return (
                      <ToggleGroupItem key={option} value={option} className={chip} aria-invalid={invalid || undefined}>
                        {optionLabel(option)}
                        {offer && (
                          <span className="font-normal text-muted-foreground">
                            {formatCents(offer.grossAmountCents)}
                          </span>
                        )}
                      </ToggleGroupItem>
                    );
                  })}
                </ToggleGroup>
                {price && totalCents > 0 && (
                  <FieldDescription>{m.bk_cards_total({ amount: formatCents(totalCents) })}</FieldDescription>
                )}
              </FieldRow>
            );
            break;
          }
          case "price":
            control = (
              <>
                {choice(
                  prices
                    .filter((price) => price.tags.includes(field.tag))
                    .map((price) => ({
                      value: price.code,
                      label: price.name,
                      hint: formatCents(price.grossAmountCents),
                    })),
                )}
                {name === "price" && shared.priorEnrollments !== undefined && shared.priorEnrollments > 0 && (
                  <FieldDescription>
                    {m.bk_course_prior_lessons({ count: String(shared.priorEnrollments) })}
                  </FieldDescription>
                )}
              </>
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
            if ((field.cap || name === "arNettingAllocations") && ticked.length > 0) {
              const ap = tickedCents(values[field.cap ?? "apAllocations"]);
              const ar = tickedCents(ticked);
              const netted = Math.min(ap, ar);
              control = (
                <>
                  {control}
                  <FieldDescription className="flex flex-wrap gap-x-3">
                    <span>{m.bk_netted_total({ amount: formatCents(netted) })}</span>
                    {!field.cap && ar > ap && <span>{m.bk_net_to_collect({ amount: formatCents(ar - ap) })}</span>}
                    {!field.cap && ap > ar && <span>{m.bk_net_to_pay({ amount: formatCents(ap - ar) })}</span>}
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
