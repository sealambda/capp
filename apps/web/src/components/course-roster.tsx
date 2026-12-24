import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelectOption } from "@capp/ui/components/native-select";
import { cn } from "@capp/ui/lib/utils";
import { useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pencil, Plus, ReceiptText, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { MoneyField, Nothing, row, showError, showWarnings, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { InUse } from "~/components/catalog.tsx";
import { newParticipant, ParticipantFields, participantSchema } from "~/components/course-participant.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import type { Course, Price, Template } from "~/lib/courses.ts";
import { client, orpc } from "~/lib/orpc.ts";

export function CourseRosterDialog({
  orgSlug,
  course,
  templates,
  prices,
  canManage,
  onUpdated,
  onClose,
}: {
  orgSlug: string;
  course: Course;
  templates: Template[];
  prices: Price[];
  canManage: boolean;
  onUpdated: (course: Course) => void;
  onClose: () => void;
}) {
  const refresh = useRefreshBooks();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const detail = useQuery(orpc.courses.getCourse.queryOptions({ input: { orgSlug, id: course.id } }));
  const participants = detail.data?.participants ?? [];

  async function charge(enrollmentId: string) {
    const { warnings } = await client.courses.chargeParticipant({ orgSlug, id: course.id, enrollmentId });
    showWarnings(warnings);
  }

  async function chargeParticipant(enrollmentId: string) {
    setBusyId(enrollmentId);
    try {
      await charge(enrollmentId);
      toast.success(m.crs_participant_charged());
    } catch (error) {
      showError(error);
    } finally {
      await refresh();
      setBusyId(null);
    }
  }

  async function removeParticipant(enrollmentId: string) {
    setBusyId(enrollmentId);
    try {
      await client.courses.removeParticipant({ orgSlug, id: course.id, enrollmentId });
      await refresh();
      await detail.refetch();
      toast.success(m.crs_participant_removed());
    } catch (error) {
      showError(error);
    } finally {
      setBusyId(null);
    }
  }

  if (editing) {
    return (
      <CourseInstanceEditForm
        orgSlug={orgSlug}
        course={course}
        templates={templates}
        onDone={(saved) => {
          onUpdated(saved);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-sm">
        <span>
          {[
            course.code,
            course.startDate ? formatDay(course.startDate) : null,
            course.defaultPriceCents ? formatCents(course.defaultPriceCents) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {canManage && (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            <Pencil aria-hidden /> {m.crs_edit_instance()}
          </Button>
        )}
      </div>

      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-sm">{m.crs_participants()}</h3>
          {canManage && !adding && (
            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden /> {m.crs_add_participant()}
            </Button>
          )}
        </div>

        {adding && (
          <AddParticipantForm
            orgSlug={orgSlug}
            course={course}
            prices={prices}
            onCharge={charge}
            onClose={() => setAdding(false)}
          />
        )}

        {participants.length === 0 ? (
          <Nothing>{m.dir_none()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {participants.map((p) => (
              <li key={p.id}>
                <Item variant="outline">
                  <ItemContent>
                    <ItemTitle className={cn(row, "flex flex-wrap items-center gap-2")}>
                      <Link
                        to="/org/$orgSlug/directory/$partyId"
                        params={{ orgSlug, partyId: p.partyId }}
                        onClick={onClose}
                      >
                        {p.partyName}
                      </Link>
                      {(p.variantName || p.variant) && <Badge variant="outline">{p.variantName ?? p.variant}</Badge>}
                    </ItemTitle>
                    <ItemDescription className="flex flex-wrap items-center gap-2">
                      {p.priceCents !== null && <span>{formatCents(p.priceCents)}</span>}
                      {p.sourceOperationId ? (
                        <Badge variant="secondary">{m.crs_charged()}</Badge>
                      ) : (
                        <Badge variant="outline">{m.crs_unbilled()}</Badge>
                      )}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {p.sourceOperationId ? (
                      <Link
                        to="/org/$orgSlug/bookkeeping/operations/$opId"
                        params={{ orgSlug, opId: p.sourceOperationId }}
                        onClick={onClose}
                        className={buttonVariants({ variant: "outline", size: "sm" })}
                      >
                        <ReceiptText aria-hidden /> {m.crs_charged()}
                      </Link>
                    ) : (
                      canManage && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busyId === p.id}
                            onClick={() => void chargeParticipant(p.id)}
                          >
                            {m.crs_charge_action()}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busyId === p.id}
                            aria-label={m.crs_remove_participant()}
                            onClick={() => void removeParticipant(p.id)}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </>
                      )
                    )}
                  </ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const addSchema = z.object({ participant: participantSchema, chargeNow: z.boolean() });

function AddParticipantForm({
  orgSlug,
  course,
  prices,
  onCharge,
  onClose,
}: {
  orgSlug: string;
  course: Course;
  prices: Price[];
  onCharge: (enrollmentId: string) => Promise<void>;
  onClose: () => void;
}) {
  const refresh = useRefreshBooks();
  const chargeNowId = useId();
  const form = useAppForm({
    defaultValues: { participant: newParticipant, chargeNow: false },
    validators: { onChange: addSchema },
    onSubmit: async ({ value: { participant, chargeNow } }) => {
      try {
        const roster = await client.courses.addParticipant({ orgSlug, id: course.id, ...participant });
        toast.success(m.crs_participant_added());
        onClose();
        const added = roster.find((entry) => entry.partyId === participant.partyId);
        if (chargeNow && added) await onCharge(added.id);
      } catch (error) {
        showError(error);
      } finally {
        await refresh();
      }
    },
  });
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  return (
    <Card>
      <CardContent className="pt-4">
        <form className="grid gap-3" onSubmit={submit(form)} noValidate>
          <form.AppField name="participant">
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
          <form.AppField name="chargeNow">
            {(field) => (
              <Field orientation="horizontal">
                <Checkbox
                  id={chargeNowId}
                  checked={field.state.value}
                  onCheckedChange={(checked) => field.handleChange(checked === true)}
                />
                <FieldLabel htmlFor={chargeNowId}>{m.crs_charge_now()}</FieldLabel>
              </Field>
            )}
          </form.AppField>
          <div className="flex gap-2">
            <form.AppForm>
              <form.SubmitButton>{m.crs_add_participant()}</form.SubmitButton>
            </form.AppForm>
            <Button type="button" variant="ghost" onClick={onClose}>
              {m.cancel()}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

const courseEditSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
  templateId: z.string(),
  defaultPriceCents: z.number().optional(),
  active: z.boolean(),
});

function CourseInstanceEditForm({
  orgSlug,
  course,
  templates,
  onDone,
  onCancel,
}: {
  orgSlug: string;
  course: Course;
  templates: Template[];
  onDone: (saved: Course) => void;
  onCancel: () => void;
}) {
  const refresh = useRefreshBooks();
  const form = useAppForm({
    defaultValues: {
      code: course.code,
      name: course.name,
      startDate: course.startDate ?? "",
      templateId: course.templateId ?? "",
      defaultPriceCents: course.defaultPriceCents ?? undefined,
      active: course.active,
    } as z.input<typeof courseEditSchema>,
    validators: { onChange: courseEditSchema },
    onSubmit: async ({ value }) => {
      try {
        const saved = await client.courses.saveCourse({
          orgSlug,
          id: course.id,
          ...value,
          startDate: value.startDate || null,
          defaultPriceCode: course.instancePriceCode,
        });
        await refresh();
        toast.success(m.dir_saved());
        onDone(saved);
      } catch (error) {
        showError(error);
      }
    },
  });
  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="templateId">
          {(field) => (
            <field.SelectField label={m.crs_template()}>
              <NativeSelectOption value="">{m.crs_template_none()}</NativeSelectOption>
              {templates.map((tpl) => (
                <NativeSelectOption key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </NativeSelectOption>
              ))}
            </field.SelectField>
          )}
        </form.AppField>
        <form.AppField name="code">{(field) => <field.TextField label={m.dir_code()} />}</form.AppField>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="startDate">
          {(field) => <field.TextField label={m.crs_start()} type="date" />}
        </form.AppField>
        <form.AppField name="defaultPriceCents">
          {(field) => (
            <MoneyField
              label={m.crs_default_price_override()}
              value={field.state.value}
              onChange={field.handleChange}
            />
          )}
        </form.AppField>
        <form.AppField name="active">
          {(field) => <InUse value={field.state.value} onChange={field.handleChange} />}
        </form.AppField>
        <div className="flex gap-2">
          <form.AppForm>
            <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
          </form.AppForm>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {m.cancel()}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
