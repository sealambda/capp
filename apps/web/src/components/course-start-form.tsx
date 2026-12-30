import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { NativeSelectOption } from "@capp/ui/components/native-select";
import { useStore } from "@tanstack/react-form";
import { Plus, Trash2 } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { MoneyField, PartyPicker, showError, showWarnings, today, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { newParticipant, ParticipantFields, participantSchema } from "~/components/course-participant.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { codeFrom } from "~/lib/codes.ts";
import { courseCents, type Price, type Template } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";

const instantiateSchema = z.object({
  kind: z.enum(["course", "project"]),
  beneficiaryPartyId: z.string().optional(),
  templateId: z.string(),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
  defaultPriceCents: z.number().optional(),
  participants: z.array(participantSchema),
  chargeNow: z.boolean(),
});

/** The name an edition of `template` starts with. */
const suggestedName = (template: Template | undefined, date: string) =>
  template ? `${template.name} ${formatDay(date, { month: "long", year: "numeric" })}` : "";

export function InstantiateCourseForm({
  orgSlug,
  templates,
  initialTemplate,
  takenCodes,
  prices,
  onDone,
}: {
  orgSlug: string;
  templates: Template[];
  initialTemplate: Template | undefined;
  takenCodes: string[];
  prices: Price[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const chargeNowId = useId();
  const form = useAppForm({
    defaultValues: {
      kind: "course",
      beneficiaryPartyId: "",
      templateId: initialTemplate?.id ?? "",
      name: suggestedName(initialTemplate, today()),
      startDate: today(),
      participants: [],
      chargeNow: false,
    } as z.input<typeof instantiateSchema>,
    validators: { onChange: instantiateSchema },
    onSubmit: async ({ value }) => {
      try {
        const { course: created, participants: enrolled } = await client.courses.instantiateCourse({
          orgSlug,
          kind: value.kind,
          beneficiaryPartyId: value.kind === "project" ? value.beneficiaryPartyId || null : null,
          templateId: value.templateId,
          code: codeFrom(value.name, takenCodes),
          name: value.name,
          startDate: value.startDate || null,
          defaultPriceCents: course.defaultPriceCents,
          participants: value.participants,
        });
        // The course exists from here on: whoever could not be charged still can be, from its roster.
        if (value.chargeNow) {
          const warnings = new Set<string>();
          try {
            for (const { id: enrollmentId } of enrolled) {
              const charged = await client.courses.chargeParticipant({ orgSlug, id: created.id, enrollmentId });
              for (const warning of charged.warnings) warnings.add(warning);
            }
          } catch (error) {
            showError(error);
          }
          showWarnings([...warnings]);
        }
        await refresh();
        toast.success(m.crs_instance_created({ name: created.name }));
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  const { kind, templateId, startDate, defaultPriceCents } = useStore(form.store, (state) => state.values);
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  const template = templates.find((row) => row.id === templateId);
  const variants = template?.variants ?? [];
  // The course as it will be. With variants each has its own price: the amount is neither asked nor sent.
  const course = {
    startDate,
    variants,
    defaultPriceCode: template?.defaultPriceCode ?? null,
    defaultPriceCents: variants.length > 0 ? undefined : defaultPriceCents,
  };
  const templateCents = template && courseCents(prices, { ...template, startDate });

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="kind">
          {(field) => (
            <field.SelectField label={m.bk_field_activity_type()}>
              <NativeSelectOption value="course">{m.crs_kind_course()}</NativeSelectOption>
              <NativeSelectOption value="project">{m.crs_kind_project()}</NativeSelectOption>
            </field.SelectField>
          )}
        </form.AppField>
        {kind === "project" && (
          <form.AppField name="beneficiaryPartyId">
            {(field) => (
              <PartyPicker
                orgSlug={orgSlug}
                label={m.crs_beneficiary()}
                value={field.state.value || undefined}
                onChange={(id) => field.handleChange(id ?? "")}
              />
            )}
          </form.AppField>
        )}
        <form.AppField
          name="templateId"
          listeners={{
            onChange: ({ value }) => {
              const { startDate: date, participants } = form.state.values;
              const next = templates.find((row) => row.id === value);
              // A variant belongs to one template.
              form.setFieldValue(
                "participants",
                participants.map((row) => ({ ...row, variant: "" })),
              );
              if (!next) return;
              form.setFieldValue("name", suggestedName(next, date || today()));
            },
          }}
        >
          {(field) => (
            <field.SelectField label={m.crs_template()}>
              <NativeSelectOption value="">{m.crs_template_none()}</NativeSelectOption>
              {templates.map((row) => (
                <NativeSelectOption key={row.id} value={row.id}>
                  {row.name}
                </NativeSelectOption>
              ))}
            </field.SelectField>
          )}
        </form.AppField>
        <form.AppField name="startDate">
          {(field) => <field.TextField label={m.crs_start()} type="date" />}
        </form.AppField>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        {variants.length === 0 && (
          <form.AppField name="defaultPriceCents">
            {(field) => (
              <MoneyField
                label={m.crs_default_price_override()}
                value={field.state.value}
                onChange={field.handleChange}
              >
                <FieldDescription>
                  {templateCents !== undefined && `${m.crs_default_price()}: ${formatCents(templateCents)}. `}
                  {m.crs_default_price_override_hint()}
                </FieldDescription>
              </MoneyField>
            )}
          </form.AppField>
        )}

        <form.AppField name="participants" mode="array">
          {(rows) => (
            <div className="grid gap-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium text-sm">{m.crs_participants()}</h3>
                <Button type="button" variant="outline" size="sm" onClick={() => rows.pushValue(newParticipant)}>
                  <Plus aria-hidden /> {m.crs_add_participant()}
                </Button>
              </div>
              {rows.state.value.map((_, index) => (
                // Rows have no identity of their own: the index is their key.
                <Card key={index} role="group" aria-label={`${m.crs_participants()} ${index + 1}`}>
                  <CardContent className="grid gap-3 pt-4">
                    <form.AppField name={`participants[${index}]`}>
                      {(field) => (
                        <ParticipantFields
                          orgSlug={orgSlug}
                          course={course}
                          prices={prices}
                          value={field.state.value}
                          onChange={field.handleChange}
                          attempted={attempted}
                        />
                      )}
                    </form.AppField>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="justify-self-start text-muted-foreground"
                      onClick={() => rows.removeValue(index)}
                    >
                      <Trash2 aria-hidden /> {m.crs_remove_participant()}
                    </Button>
                  </CardContent>
                </Card>
              ))}
              {rows.state.value.length > 0 && (
                <form.AppField name="chargeNow">
                  {(field) => (
                    <Field orientation="horizontal">
                      <Checkbox
                        id={chargeNowId}
                        checked={field.state.value}
                        onCheckedChange={(checked) => field.handleChange(checked === true)}
                      />
                      <div>
                        <FieldLabel htmlFor={chargeNowId}>{m.crs_charge_now()}</FieldLabel>
                        <FieldDescription>{m.crs_charge_now_hint()}</FieldDescription>
                      </div>
                    </Field>
                  )}
                </form.AppField>
              )}
            </div>
          )}
        </form.AppField>

        <form.AppForm>
          <form.SubmitButton>{m.crs_instantiate()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
