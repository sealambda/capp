import { choosePrice, inForce } from "@capp/api/schemas";
import { formatCents, summarizeOperation } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { FieldGroup } from "@capp/ui/components/field";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { useStore } from "@tanstack/react-form";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CancelLink,
  row,
  showError,
  showWarnings,
  today,
  useRefreshBooks,
  warningMessage,
} from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { FieldList } from "~/components/recipe-fields.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import {
  clean,
  itemsField,
  missing,
  type Pickers,
  type Price,
  type Recipe,
  type Shared,
  tickedCents,
  type Values,
} from "~/lib/recipe-input.ts";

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
        if (recipe.recipeId === "course_enrollment" && fieldApi.name === "course") {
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
        if (recipe.recipeId === "course_enrollment" && fieldApi.name === "track") {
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

export type RecordFormApi = ReturnType<typeof useRecordForm>;

export function RecordForm({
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
  const enrolMember = recipe.recipeId === "course_enrollment" && typeof values.member === "string" ? values.member : "";
  const enrolCourse = recipe.recipeId === "course_enrollment" && typeof values.course === "string" ? values.course : "";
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
  const cashBox = recipe.recipeId === "cash_deposit" ? (catalog.cashBoxCents ?? 0) : 0;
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
