import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { cn } from "@capp/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pencil, Plus, ReceiptText, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  MoneyField,
  Nothing,
  PartyPicker,
  row,
  showError,
  showWarnings,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import { InUse } from "~/components/catalog.tsx";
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
  const [newPartyId, setNewPartyId] = useState<string | undefined>(undefined);
  const [newVariant, setNewVariant] = useState("");
  const [newPriceCents, setNewPriceCents] = useState<number | undefined>(undefined);
  const [newChargeNow, setNewChargeNow] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const chargeNowId = useId();

  const detail = useQuery(orpc.courses.getCourse.queryOptions({ input: { orgSlug, id: course.id } }));
  const participants = detail.data?.participants ?? [];
  const variants = course.variants;
  const priceTag = course.priceTag ?? "corso";
  const variantPriceOf = (variant: { code: string; priceCode?: string | null | undefined }) =>
    variant.priceCode
      ? prices.find((p) => p.code === variant.priceCode && !p.retiredOn)
      : prices.find((p) => p.tags.includes(priceTag) && p.conditions.variant === variant.code && !p.retiredOn);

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

  async function addParticipant() {
    if (!newPartyId) return;
    setBusyId("add");
    try {
      const added = await client.courses.addParticipant({
        orgSlug,
        id: course.id,
        partyId: newPartyId,
        variant: variants.length > 0 && newVariant ? newVariant : null,
        priceCents: newPriceCents ?? null,
      });
      setNewPartyId(undefined);
      setNewVariant("");
      setNewPriceCents(undefined);
      setNewChargeNow(false);
      setAdding(false);
      toast.success(m.crs_participant_added());
      const enrollment = added.find((row) => row.partyId === newPartyId);
      if (newChargeNow && enrollment) await charge(enrollment.id);
    } catch (error) {
      showError(error);
    } finally {
      await refresh();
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
          <Card>
            <CardContent className="grid gap-3 pt-4">
              <PartyPicker
                orgSlug={orgSlug}
                label={m.bk_field_member()}
                value={newPartyId}
                onChange={setNewPartyId}
                canAdd
              />
              {variants.length > 0 && (
                <Field>
                  <FieldLabel>{m.crs_variant_optional()}</FieldLabel>
                  <NativeSelect className="w-full" value={newVariant} onChange={(e) => setNewVariant(e.target.value)}>
                    <NativeSelectOption value="">{m.bk_choose()}</NativeSelectOption>
                    {variants.map((variant) => {
                      const pr = variantPriceOf(variant);
                      return (
                        <NativeSelectOption key={variant.code} value={variant.code}>
                          {variant.name}
                          {pr ? ` · ${formatCents(pr.grossAmountCents)}` : ""}
                        </NativeSelectOption>
                      );
                    })}
                  </NativeSelect>
                </Field>
              )}
              <MoneyField label={m.bk_field_override_amount()} value={newPriceCents} onChange={setNewPriceCents} />
              <Field orientation="horizontal">
                <Checkbox
                  id={chargeNowId}
                  checked={newChargeNow}
                  onCheckedChange={(checked) => setNewChargeNow(checked === true)}
                />
                <FieldLabel htmlFor={chargeNowId}>{m.crs_charge_now()}</FieldLabel>
              </Field>
              <div className="flex gap-2">
                <Button disabled={!newPartyId || busyId === "add"} onClick={() => void addParticipant()}>
                  {m.crs_add_participant()}
                </Button>
                <Button variant="ghost" onClick={() => setAdding(false)}>
                  {m.cancel()}
                </Button>
              </div>
            </CardContent>
          </Card>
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

const courseEditSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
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
  const [priceOverride, setPriceOverride] = useState<number | undefined>(course.defaultPriceCents ?? undefined);
  const [templateId, setTemplateId] = useState(course.templateId ?? "");
  const templateSelectId = useId();
  const form = useAppForm({
    defaultValues: {
      code: course.code,
      name: course.name,
      startDate: course.startDate ?? "",
      active: course.active,
    },
    validators: { onChange: courseEditSchema },
    onSubmit: async ({ value }) => {
      try {
        const saved = await client.courses.saveCourse({
          orgSlug,
          id: course.id,
          code: value.code,
          name: value.name,
          startDate: value.startDate || null,
          templateId: templateId || null,
          defaultPriceCode: course.instancePriceCode,
          defaultPriceCents: priceOverride ?? null,
          active: value.active,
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
        <Field>
          <FieldLabel htmlFor={templateSelectId}>{m.crs_template()}</FieldLabel>
          <NativeSelect
            id={templateSelectId}
            className="w-full"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            <NativeSelectOption value="">{m.crs_template_none()}</NativeSelectOption>
            {templates.map((tpl) => (
              <NativeSelectOption key={tpl.id} value={tpl.id}>
                {tpl.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <form.AppField name="code">{(field) => <field.TextField label={m.dir_code()} />}</form.AppField>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="startDate">
          {(field) => <field.TextField label={m.crs_start()} type="date" />}
        </form.AppField>
        <MoneyField label={m.crs_default_price_override()} value={priceOverride} onChange={setPriceOverride} />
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
