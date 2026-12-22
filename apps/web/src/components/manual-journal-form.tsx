import type { AppRouterClient } from "@capp/api";
import { formatCents, summarizeOperation } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@capp/ui/components/collapsible";
import { Field, FieldError, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { useStore } from "@tanstack/react-form";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { client } from "~/lib/orpc.ts";
import {
  CancelLink,
  Choice,
  MoneyField,
  PartyPicker,
  showError,
  showWarnings,
  TextInput,
  today,
  useRefreshBooks,
} from "./bookkeeping.tsx";
import { submit, useAppForm } from "./form.tsx";

type Pickers = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>;

type JournalLineValue = {
  accountCode: string;
  side: "debit" | "credit";
  amountCents: number | undefined;
  fiscalNature: "" | "institutional" | "commercial" | "none";
  party?: string | undefined;
  boat: string;
  course: string;
  externalRef: string;
};

const emptyLine = (side: "debit" | "credit" = "debit"): JournalLineValue => ({
  accountCode: "",
  side,
  amountCents: undefined,
  fiscalNature: "",
  party: undefined,
  boat: "",
  course: "",
  externalRef: "",
});

const lineSchema = z.object({
  accountCode: z.string().min(1),
  side: z.enum(["debit", "credit"]),
  amountCents: z.number().int().positive(),
  fiscalNature: z.enum(["", "institutional", "commercial", "none"]),
  party: z.string().optional(),
  boat: z.string(),
  course: z.string(),
  externalRef: z.string(),
});

const manualSchema = z.object({
  date: z.iso.date(),
  narration: z.string().trim().min(1).max(500),
  lines: z.array(lineSchema).min(2).max(30),
});

/** Advanced double-entry journal form (`scrittura_manuale`). */
export function ManualJournalForm({
  orgSlug,
  pickers,
  access,
  initial,
  draftId,
}: {
  orgSlug: string;
  pickers: Pickers;
  access: "post" | "draft";
  initial?: Record<string, unknown> | undefined;
  draftId?: string | undefined;
}) {
  const navigate = useNavigate();
  const refresh = useRefreshBooks();
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  const initialLines: JournalLineValue[] = Array.isArray(initial?.lines)
    ? (initial.lines as Record<string, unknown>[]).map((line) => ({
        accountCode: typeof line.accountCode === "string" ? line.accountCode : "",
        side: line.side === "credit" ? "credit" : "debit",
        amountCents: typeof line.amountCents === "number" ? line.amountCents : undefined,
        fiscalNature:
          line.fiscalNature === "institutional" || line.fiscalNature === "commercial" || line.fiscalNature === "none"
            ? line.fiscalNature
            : "",
        party: typeof line.party === "string" ? line.party : undefined,
        boat: typeof line.boat === "string" ? line.boat : "",
        course: typeof line.course === "string" ? line.course : "",
        externalRef: typeof line.externalRef === "string" ? line.externalRef : "",
      }))
    : [emptyLine("debit"), emptyLine("credit")];

  const form = useAppForm({
    defaultValues: {
      date: typeof initial?.date === "string" ? initial.date : today(),
      narration: typeof initial?.narration === "string" ? initial.narration : "",
      lines: initialLines,
    },
    validators: { onChange: manualSchema },
    onSubmit: async ({ value }) => {
      const debits = value.lines
        .filter((line) => line.side === "debit")
        .reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
      const credits = value.lines
        .filter((line) => line.side === "credit")
        .reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
      if (debits !== credits || debits <= 0) {
        toast.error(m.error_unbalanced_entry());
        return;
      }
      try {
        const { operation, warnings } = await clientSubmit(orgSlug, idempotencyKey, {
          date: value.date,
          narration: value.narration.trim(),
          lines: value.lines.map((line) => ({
            accountCode: line.accountCode,
            side: line.side,
            amountCents: line.amountCents ?? 0,
            ...(line.fiscalNature ? { fiscalNature: line.fiscalNature } : {}),
            ...(line.party ? { party: line.party } : {}),
            ...(line.boat ? { boat: line.boat } : {}),
            ...(line.course ? { course: line.course } : {}),
            ...(line.externalRef.trim() ? { externalRef: line.externalRef.trim() } : {}),
          })),
        });
        if (draftId) {
          await clientDiscard(orgSlug, draftId);
        }
        await refresh();
        toast.success(operation.status === "draft" ? m.bk_saved_draft() : summarizeOperation(operation.summary));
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
  const debits = values.lines
    .filter((line) => line.side === "debit")
    .reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
  const credits = values.lines
    .filter((line) => line.side === "credit")
    .reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
  const diff = debits - credits;
  const balanced = diff === 0 && debits > 0;

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="date">
          {(field) => <field.TextField label={m.bk_field_date()} type="date" />}
        </form.AppField>
        <form.AppField name="narration">{(field) => <field.TextField label={m.bk_field_narration()} />}</form.AppField>

        <div className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium text-sm">{m.bk_field_lines()}</h2>
            <Badge variant={balanced ? "secondary" : "destructive"}>
              {balanced ? m.bk_manual_balanced() : m.bk_manual_unbalanced()}
            </Badge>
          </div>

          {values.lines.map((line, index) => (
            <JournalLineCard
              key={index}
              orgSlug={orgSlug}
              index={index}
              line={line}
              canRemove={values.lines.length > 2}
              pickers={pickers}
              attempted={attempted}
              remainingDiff={diff}
              onChange={(patch) => {
                const next = values.lines.map((row, at) => (at === index ? { ...row, ...patch } : row));
                form.setFieldValue("lines", next);
              }}
              onRemove={() =>
                form.setFieldValue(
                  "lines",
                  values.lines.filter((_, at) => at !== index),
                )
              }
            />
          ))}

          {values.lines.length < 30 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => form.setFieldValue("lines", [...values.lines, emptyLine(diff > 0 ? "credit" : "debit")])}
            >
              <Plus aria-hidden /> {m.bk_manual_add_line()}
            </Button>
          )}
        </div>

        <Card>
          <CardContent className="grid grid-cols-3 gap-4 pt-4 text-sm">
            <div>
              <div className="text-muted-foreground">{m.bk_manual_total_debits()}</div>
              <div className="font-semibold tabular-nums">{formatCents(debits)}</div>
            </div>
            <div>
              <div className="text-muted-foreground">{m.bk_manual_total_credits()}</div>
              <div className="font-semibold tabular-nums">{formatCents(credits)}</div>
            </div>
            <div>
              <div className="text-muted-foreground">{m.bk_manual_difference()}</div>
              <div className="font-semibold tabular-nums">{formatCents(Math.abs(diff))}</div>
            </div>
          </CardContent>
        </Card>

        <div className="flex gap-2">
          <CancelLink orgSlug={orgSlug} draft={Boolean(draftId)} />
          <form.AppForm>
            <form.SubmitButton size="lg" className="flex-1" disabled={!balanced}>
              {access === "draft" ? m.bk_submit_draft() : m.bk_record()}
            </form.SubmitButton>
          </form.AppForm>
        </div>
      </FieldGroup>
    </form>
  );
}

const clientSubmit = (orgSlug: string, idempotencyKey: string, input: Record<string, unknown>) =>
  client.bookkeeping.submitOperation({ orgSlug, recipeId: "scrittura_manuale", input, idempotencyKey });

const clientDiscard = (orgSlug: string, id: string) => client.bookkeeping.discardDraft({ orgSlug, id });

function JournalLineCard({
  orgSlug,
  index,
  line,
  canRemove,
  pickers,
  attempted,
  remainingDiff,
  onChange,
  onRemove,
}: {
  orgSlug: string;
  index: number;
  line: JournalLineValue;
  canRemove: boolean;
  pickers: Pickers;
  attempted: boolean;
  remainingDiff: number;
  onChange: (patch: Partial<JournalLineValue>) => void;
  onRemove: () => void;
}) {
  const accountId = useId();
  const boatId = useId();
  const courseId = useId();
  const accountGroups = [...new Set(pickers.allAccounts.map((a) => a.type))];
  const balanceSuggestion =
    line.amountCents === undefined && remainingDiff !== 0
      ? (remainingDiff > 0 && line.side === "credit") || (remainingDiff < 0 && line.side === "debit")
        ? Math.abs(remainingDiff)
        : undefined
      : undefined;

  return (
    <Card role="group" aria-label={`${m.bk_field_lines()} ${index + 1}`}>
      <CardContent className="pt-4">
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <Field data-invalid={(attempted && !line.accountCode) || undefined}>
              <FieldLabel htmlFor={accountId}>{m.bk_field_account_code()}</FieldLabel>
              <NativeSelect
                id={accountId}
                className="w-full"
                value={line.accountCode}
                onChange={(event) => onChange({ accountCode: event.target.value })}
              >
                <NativeSelectOption value="" disabled>
                  {m.bk_choose()}
                </NativeSelectOption>
                {accountGroups.map((group) => (
                  <optgroup key={group} label={group}>
                    {pickers.allAccounts
                      .filter((account) => account.type === group)
                      .map((account) => (
                        <NativeSelectOption key={account.code} value={account.code}>
                          {account.code} · {account.name}
                        </NativeSelectOption>
                      ))}
                  </optgroup>
                ))}
              </NativeSelect>
              {attempted && !line.accountCode && <FieldError>{m.validation_required()}</FieldError>}
            </Field>
            <Choice
              label={m.bk_field_side()}
              value={line.side}
              options={[
                { value: "debit", label: m.bk_option_debit() },
                { value: "credit", label: m.bk_option_credit() },
              ]}
              onChange={(next) => onChange({ side: next as "debit" | "credit" })}
            />
          </div>

          <MoneyField
            label={m.bk_field_amount()}
            value={line.amountCents}
            onChange={(amountCents) => onChange({ amountCents })}
            invalid={attempted && !line.amountCents}
          >
            {balanceSuggestion !== undefined && (
              <Button
                type="button"
                variant="secondary"
                className="w-auto self-start"
                onClick={() => onChange({ amountCents: balanceSuggestion })}
              >
                {m.bk_manual_balance_remaining({ amount: formatCents(balanceSuggestion) })}
              </Button>
            )}
          </MoneyField>

          <Collapsible
            defaultOpen={Boolean(line.fiscalNature || line.party || line.boat || line.course || line.externalRef)}
          >
            <CollapsibleTrigger render={<Button type="button" variant="outline" className="w-full justify-between" />}>
              {m.bk_manual_optional_details()}
              <ChevronDown className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <FieldGroup className="pt-4">
                <Choice
                  label={m.bk_field_fiscal_nature()}
                  value={line.fiscalNature || undefined}
                  options={[
                    { value: "institutional", label: m.bk_option_institutional() },
                    { value: "commercial", label: m.bk_option_commercial() },
                    { value: "none", label: m.bk_option_none() },
                  ]}
                  onChange={(next) =>
                    onChange({
                      fiscalNature: (next === line.fiscalNature ? "" : next) as JournalLineValue["fiscalNature"],
                    })
                  }
                />
                <PartyPicker
                  orgSlug={orgSlug}
                  label={m.bk_field_party()}
                  value={line.party}
                  onChange={(party) => onChange({ party })}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={boatId}>{m.bk_field_boat()}</FieldLabel>
                    <NativeSelect
                      id={boatId}
                      className="w-full"
                      value={line.boat}
                      onChange={(event) => onChange({ boat: event.target.value })}
                    >
                      <NativeSelectOption value="">—</NativeSelectOption>
                      {pickers.boats.map((boat) => (
                        <NativeSelectOption key={boat.id} value={boat.id}>
                          {boat.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={courseId}>{m.bk_field_course()}</FieldLabel>
                    <NativeSelect
                      id={courseId}
                      className="w-full"
                      value={line.course}
                      onChange={(event) => onChange({ course: event.target.value })}
                    >
                      <NativeSelectOption value="">—</NativeSelectOption>
                      {pickers.courses.map((course) => (
                        <NativeSelectOption key={course.id} value={course.id}>
                          {course.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                </div>
                <TextInput
                  label={m.bk_field_external_ref()}
                  value={line.externalRef}
                  onChange={(event) => onChange({ externalRef: event.target.value })}
                />
              </FieldGroup>
            </CollapsibleContent>
          </Collapsible>

          {canRemove && (
            <Button
              type="button"
              variant="ghost"
              className="w-auto self-start text-muted-foreground"
              onClick={onRemove}
            >
              <Trash2 aria-hidden /> {m.bk_remove_row()}
            </Button>
          )}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
