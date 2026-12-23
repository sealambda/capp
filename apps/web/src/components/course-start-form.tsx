import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { MoneyField, PartyPicker, showError, showWarnings, today, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import type { Price, Template } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";

type DraftParticipant = {
  partyId: string | undefined;
  variant: string;
  priceCents: number | undefined;
};

const instantiateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
});

export function InstantiateCourseForm({
  orgSlug,
  templates,
  initialTemplate,
  prices,
  onDone,
}: {
  orgSlug: string;
  templates: Template[];
  initialTemplate: Template | undefined;
  prices: Price[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const templateIdSelect = useId();
  const chargeNowId = useId();
  const [templateId, setTemplateId] = useState(initialTemplate?.id ?? "");
  const [defaultPriceCents, setDefaultPriceCents] = useState<number | undefined>(undefined);
  const [participants, setParticipants] = useState<DraftParticipant[]>([]);
  const [chargeNow, setChargeNow] = useState(false);

  const selectedTemplate = templates.find((t) => t.id === templateId);
  const variants = selectedTemplate?.variants ?? [];
  const priceTag = selectedTemplate?.priceTag ?? "corso";
  const templatePriceCents = selectedTemplate?.defaultPriceCode
    ? prices.find((p) => p.code === selectedTemplate.defaultPriceCode)?.grossAmountCents
    : undefined;
  const variantPriceCents = (variant: { code: string; priceCode?: string | null | undefined }) =>
    (variant.priceCode
      ? prices.find((p) => p.code === variant.priceCode && !p.retiredOn)
      : prices.find((p) => p.tags.includes(priceTag) && p.conditions.variant === variant.code && !p.retiredOn)
    )?.grossAmountCents;

  const suggestCode = (tpl: Template | undefined, date: string) =>
    tpl && date ? `${tpl.code}-${date.slice(0, 7)}` : (tpl?.code ?? "");

  const form = useAppForm({
    defaultValues: {
      code: suggestCode(initialTemplate, today()),
      name: initialTemplate ? `${initialTemplate.name} ${today().slice(0, 7)}` : "",
      startDate: today(),
    },
    validators: { onChange: instantiateSchema },
    onSubmit: async ({ value }) => {
      const validParticipants = participants.filter((p): p is DraftParticipant & { partyId: string } =>
        Boolean(p.partyId),
      );
      try {
        const { course, participants: enrolled } = await client.courses.instantiateCourse({
          orgSlug,
          templateId: templateId || null,
          code: value.code,
          name: value.name,
          startDate: value.startDate || null,
          defaultPriceCode: selectedTemplate?.defaultPriceCode ?? null,
          defaultPriceCents: defaultPriceCents ?? null,
          participants: validParticipants.map((p) => ({
            partyId: p.partyId,
            variant: variants.length > 0 && p.variant ? p.variant : null,
            priceCents: p.priceCents ?? null,
          })),
        });
        // The course exists from here on: whoever could not be charged still can be, from its roster.
        if (chargeNow) {
          const warnings = new Set<string>();
          try {
            for (const { id: enrollmentId } of enrolled) {
              const charged = await client.courses.chargeParticipant({ orgSlug, id: course.id, enrollmentId });
              for (const warning of charged.warnings) warnings.add(warning);
            }
          } catch (error) {
            showError(error);
          }
          showWarnings([...warnings]);
        }
        await refresh();
        toast.success(m.crs_instance_created({ name: course.name }));
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={templateIdSelect}>{m.crs_template()}</FieldLabel>
          <NativeSelect
            id={templateIdSelect}
            className="w-full"
            value={templateId}
            onChange={(event) => {
              const id = event.target.value;
              setTemplateId(id);
              setParticipants((rows) => rows.map((row) => ({ ...row, variant: "" })));
              const tpl = templates.find((t) => t.id === id);
              if (tpl) {
                const date = form.state.values.startDate || today();
                form.setFieldValue("code", suggestCode(tpl, date));
                form.setFieldValue("name", `${tpl.name} ${date.slice(0, 7)}`);
              }
            }}
          >
            <NativeSelectOption value="">{m.crs_template_none()}</NativeSelectOption>
            {templates.map((template) => (
              <NativeSelectOption key={template.id} value={template.id}>
                {template.name}
                {template.variants.length > 0
                  ? ` (${m.crs_variants_count({ count: String(template.variants.length) })})`
                  : ""}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <form.AppField name="startDate">
            {(field) => <field.TextField label={m.crs_start()} type="date" />}
          </form.AppField>
          <form.AppField name="code">{(field) => <field.TextField label={m.dir_code()} />}</form.AppField>
        </div>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        {variants.length === 0 && (
          <MoneyField label={m.crs_default_price_override()} value={defaultPriceCents} onChange={setDefaultPriceCents}>
            <FieldDescription>
              {templatePriceCents !== undefined
                ? `${m.crs_default_price()}: ${formatCents(templatePriceCents)}. ${m.crs_default_price_override_hint()}`
                : m.crs_default_price_override_hint()}
            </FieldDescription>
          </MoneyField>
        )}

        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium text-sm">{m.crs_participants()}</h3>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setParticipants([...participants, { partyId: undefined, variant: "", priceCents: undefined }])
              }
            >
              <Plus aria-hidden /> {m.crs_add_participant()}
            </Button>
          </div>
          {participants.map((p, index) => (
            <Card key={index}>
              <CardContent className="grid gap-3 pt-4">
                <PartyPicker
                  orgSlug={orgSlug}
                  label={m.bk_field_member()}
                  value={p.partyId}
                  onChange={(partyId) =>
                    setParticipants(participants.map((row, at) => (at === index ? { ...row, partyId } : row)))
                  }
                  canAdd
                />
                {variants.length > 0 && (
                  <Field>
                    <FieldLabel>{m.crs_variant_optional()}</FieldLabel>
                    <NativeSelect
                      className="w-full"
                      value={p.variant}
                      onChange={(event) =>
                        setParticipants(
                          participants.map((row, at) => (at === index ? { ...row, variant: event.target.value } : row)),
                        )
                      }
                    >
                      <NativeSelectOption value="">{m.bk_choose()}</NativeSelectOption>
                      {variants.map((variant) => {
                        const cents = variantPriceCents(variant);
                        return (
                          <NativeSelectOption key={variant.code} value={variant.code}>
                            {variant.name}
                            {cents !== undefined ? ` · ${formatCents(cents)}` : ""}
                          </NativeSelectOption>
                        );
                      })}
                    </NativeSelect>
                  </Field>
                )}
                <MoneyField
                  label={m.bk_field_override_amount()}
                  value={p.priceCents}
                  onChange={(priceCents) =>
                    setParticipants(participants.map((row, at) => (at === index ? { ...row, priceCents } : row)))
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-self-start text-muted-foreground"
                  onClick={() => setParticipants(participants.filter((_, at) => at !== index))}
                >
                  <Trash2 aria-hidden /> {m.crs_remove_participant()}
                </Button>
              </CardContent>
            </Card>
          ))}
          {participants.length > 0 && (
            <Field orientation="horizontal">
              <Checkbox
                id={chargeNowId}
                checked={chargeNow}
                onCheckedChange={(checked) => setChargeNow(checked === true)}
              />
              <div>
                <FieldLabel htmlFor={chargeNowId}>{m.crs_charge_now()}</FieldLabel>
                <FieldDescription>{m.crs_charge_now_hint()}</FieldDescription>
              </div>
            </Field>
          )}
        </div>

        <form.AppForm>
          <form.SubmitButton>{m.crs_instantiate()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
