import type { AppRouterClient } from "@capp/api";
import { PATENTE_TRACK_CODES } from "@capp/api/schemas";
import { formatCents, formatDay, optionLabel } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@capp/ui/components/tabs";
import { cn } from "@capp/ui/lib/utils";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Pencil, Plus, ReceiptText, Trash2, Users } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  Chips,
  MoneyField,
  Nothing,
  PageHeader,
  PartyPicker,
  RouteError,
  row,
  showError,
  showWarnings,
  today,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import { InUse } from "~/components/catalog.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";

// Course templates (what the school offers) and course instances/editions (specific runs with a
// start date, optional price override, and enrolled participants).

type Course = Awaited<ReturnType<AppRouterClient["courses"]["listCourses"]>>[number];
type Template = Awaited<ReturnType<AppRouterClient["courses"]["listTemplates"]>>[number];
type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];
type Participant = Awaited<ReturnType<AppRouterClient["courses"]["getCourse"]>>["participants"][number];

const coursesQuery = (orgSlug: string) => orpc.courses.listCourses.queryOptions({ input: { orgSlug } });
const templatesQuery = (orgSlug: string) => orpc.courses.listTemplates.queryOptions({ input: { orgSlug } });
const pricesQuery = (orgSlug: string) => orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } });

export const Route = createFileRoute("/org/$orgSlug/courses")({
  validateSearch: z.object({ tab: z.enum(["instances", "templates"]).optional() }),
  loader: ({ context: { queryClient }, params: { orgSlug } }) =>
    Promise.all([
      queryClient.ensureQueryData(coursesQuery(orgSlug)),
      queryClient.ensureQueryData(templatesQuery(orgSlug)),
      queryClient.ensureQueryData(pricesQuery(orgSlug)),
    ]),
  errorComponent: RouteError,
  component: CoursesPage,
});

function CoursesPage() {
  const { orgSlug } = Route.useParams();
  const { tab = "instances" } = Route.useSearch();
  const { role } = Route.useRouteContext().organization;
  // Mirrors the server policy (`courses:manage`); the server still enforces it.
  const canManage = role === "owner" || role === "admin";
  const { data: courses } = useSuspenseQuery(coursesQuery(orgSlug));
  const { data: templates } = useSuspenseQuery(templatesQuery(orgSlug));
  const { data: prices } = useSuspenseQuery(pricesQuery(orgSlug));

  const [instantiating, setInstantiating] = useState<{ template?: Template } | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<{ template?: Template } | null>(null);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [activeTab, setActiveTab] = useState<"instances" | "templates">(tab);

  const priceAmountOf = (code: string | null) =>
    code ? prices.find((price) => price.code === code)?.grossAmountCents : undefined;

  return (
    <>
      <PageHeader title={m.crs_title()} description={m.crs_description()}>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setEditingTemplate({})}>
              <Plus aria-hidden /> {m.crs_add_template()}
            </Button>
            <Button onClick={() => setInstantiating({})}>
              <Plus aria-hidden /> {m.crs_instantiate()}
            </Button>
          </div>
        )}
      </PageHeader>

      <Tabs
        value={activeTab}
        onValueChange={(next) => setActiveTab(next as "instances" | "templates")}
        className="gap-4"
      >
        <TabsList>
          <TabsTrigger value="instances">{m.crs_tab_instances()}</TabsTrigger>
          <TabsTrigger value="templates">{m.crs_tab_templates()}</TabsTrigger>
        </TabsList>

        <TabsContent value="instances" className="grid gap-2">
          {courses.length === 0 ? (
            <Nothing>{m.dir_none()}</Nothing>
          ) : (
            <ul className="grid gap-2">
              {courses.map((course) => {
                const effectivePrice = course.defaultPriceCents ?? priceAmountOf(course.defaultPriceCode);
                return (
                  <li key={course.id}>
                    <Item variant="outline">
                      <ItemContent className={cn(!course.active && "text-muted-foreground line-through")}>
                        <ItemTitle className={cn(row, "flex flex-wrap items-center gap-2")}>
                          <span>{course.name}</span>
                          {course.templateKind === "patente" && (
                            <Badge variant="secondary">{m.crs_kind_patente()}</Badge>
                          )}
                          {course.participantCount > 0 && (
                            <Badge variant="outline">
                              {m.crs_participants_count({ count: String(course.participantCount) })}
                            </Badge>
                          )}
                        </ItemTitle>
                        <ItemDescription>
                          {[
                            course.code,
                            course.startDate ? formatDay(course.startDate) : null,
                            effectivePrice !== undefined ? formatCents(effectivePrice) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Button variant="outline" size="sm" onClick={() => setSelectedCourse(course)}>
                          <Users aria-hidden /> {m.crs_roster()}
                        </Button>
                      </ItemActions>
                    </Item>
                  </li>
                );
              })}
            </ul>
          )}
        </TabsContent>

        <TabsContent value="templates" className="grid gap-2">
          {templates.length === 0 ? (
            <Nothing>{m.dir_none()}</Nothing>
          ) : (
            <ul className="grid gap-2">
              {templates.map((template) => {
                const priceCents = priceAmountOf(template.defaultPriceCode);
                return (
                  <li key={template.id}>
                    <Item variant="outline">
                      <ItemContent className={cn(!template.active && "text-muted-foreground line-through")}>
                        <ItemTitle className={cn(row, "flex flex-wrap items-center gap-2")}>
                          <span>{template.name}</span>
                          <Badge variant={template.kind === "patente" ? "secondary" : "outline"}>
                            {template.kind === "patente" ? m.crs_kind_patente() : m.crs_kind_standard()}
                          </Badge>
                        </ItemTitle>
                        <ItemDescription>
                          {[
                            template.code,
                            priceCents !== undefined ? formatCents(priceCents) : null,
                            template.defaultAccountCode,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </ItemDescription>
                      </ItemContent>
                      {canManage && (
                        <ItemActions>
                          <Button variant="outline" size="sm" onClick={() => setInstantiating({ template })}>
                            <Plus aria-hidden /> {m.crs_instantiate()}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={m.bk_draft_edit()}
                            onClick={() => setEditingTemplate({ template })}
                          >
                            <Pencil aria-hidden />
                          </Button>
                        </ItemActions>
                      )}
                    </Item>
                  </li>
                );
              })}
            </ul>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={instantiating !== null} onOpenChange={(open) => !open && setInstantiating(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{m.crs_instantiate()}</DialogTitle>
          </DialogHeader>
          {instantiating && (
            <InstantiateCourseForm
              orgSlug={orgSlug}
              templates={templates.filter((t) => t.active)}
              initialTemplate={instantiating.template}
              prices={prices}
              onDone={() => setInstantiating(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={editingTemplate !== null} onOpenChange={(open) => !open && setEditingTemplate(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{m.crs_template()}</DialogTitle>
          </DialogHeader>
          {editingTemplate && (
            <TemplateForm
              orgSlug={orgSlug}
              template={editingTemplate.template}
              prices={prices}
              onDone={() => setEditingTemplate(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={selectedCourse !== null} onOpenChange={(open) => !open && setSelectedCourse(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selectedCourse?.name ?? ""}</DialogTitle>
          </DialogHeader>
          {selectedCourse && (
            <CourseRosterDialog
              orgSlug={orgSlug}
              course={selectedCourse}
              templates={templates}
              prices={prices}
              canManage={canManage}
              onUpdated={(updated) => setSelectedCourse(updated)}
              onClose={() => setSelectedCourse(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

const templateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["standard", "patente"]),
  priceTag: z.string().trim().min(1).max(40),
  defaultPriceCode: z.string(),
  defaultAccountCode: z.string().regex(/^\d{4}$/),
  active: z.boolean(),
});

function TemplateForm({
  orgSlug,
  template,
  prices,
  onDone,
}: {
  orgSlug: string;
  template: Template | undefined;
  prices: Price[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const priceId = useId();
  const coursePrices = prices.filter((p) => p.tags.includes("corso") && !p.retiredOn);
  const form = useAppForm({
    defaultValues: {
      code: template?.code ?? "",
      name: template?.name ?? "",
      kind: (template?.kind ?? "standard") as "standard" | "patente",
      priceTag: template?.priceTag ?? "corso",
      defaultPriceCode: template?.defaultPriceCode ?? "",
      defaultAccountCode: template?.defaultAccountCode ?? "4030",
      active: template?.active ?? true,
    },
    validators: { onChange: templateSchema },
    onSubmit: async ({ value }) => {
      try {
        await client.courses.saveTemplate({
          orgSlug,
          ...(template ? { id: template.id } : {}),
          ...value,
          defaultPriceCode: value.defaultPriceCode || null,
        });
        await refresh();
        toast.success(m.dir_saved());
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="code">{(field) => <field.TextField label={m.dir_code()} />}</form.AppField>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="kind">
          {(field) => (
            <Chips
              label={m.crs_kind()}
              value={field.state.value}
              options={[
                { value: "standard", label: m.crs_kind_standard() },
                { value: "patente", label: m.crs_kind_patente() },
              ]}
              onChange={(next) => {
                field.handleChange(next as "standard" | "patente");
                form.setFieldValue("defaultAccountCode", next === "patente" ? "4020" : "4030");
              }}
            />
          )}
        </form.AppField>
        <form.AppField name="defaultPriceCode">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={priceId}>{m.crs_default_price()}</FieldLabel>
              <NativeSelect
                id={priceId}
                className="w-full"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
              >
                <NativeSelectOption value="">—</NativeSelectOption>
                {coursePrices.map((price) => (
                  <NativeSelectOption key={price.code} value={price.code}>
                    {price.name} · {formatCents(price.grossAmountCents)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
        </form.AppField>
        <div className="grid gap-4 sm:grid-cols-2">
          <form.AppField name="priceTag">{(field) => <field.TextField label={m.crs_price_tag()} />}</form.AppField>
          <form.AppField name="defaultAccountCode">
            {(field) => <field.TextField label={m.crs_default_account()} />}
          </form.AppField>
        </div>
        <form.AppField name="active">
          {(field) => <InUse value={field.state.value} onChange={field.handleChange} />}
        </form.AppField>
        <form.AppForm>
          <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}

type DraftParticipant = {
  partyId: string | undefined;
  track: string;
  priceCents: number | undefined;
};

const instantiateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  startDate: z.string(),
});

function InstantiateCourseForm({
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
  const isPatente = selectedTemplate?.kind === "patente";
  const templatePriceCents = selectedTemplate?.defaultPriceCode
    ? prices.find((p) => p.code === selectedTemplate.defaultPriceCode)?.grossAmountCents
    : undefined;
  const trackPriceCents = (track: string) =>
    prices.find((p) => p.tags.includes("patente") && p.conditions.track === track && !p.retiredOn)?.grossAmountCents;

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
        const { course } = await client.courses.instantiateCourse({
          orgSlug,
          templateId: templateId || null,
          code: value.code,
          name: value.name,
          startDate: value.startDate || null,
          defaultPriceCode: selectedTemplate?.defaultPriceCode ?? null,
          defaultPriceCents: defaultPriceCents ?? null,
          participants: validParticipants.map((p) => ({
            partyId: p.partyId,
            track: isPatente && p.track ? (p.track as (typeof PATENTE_TRACK_CODES)[number]) : null,
            priceCents: p.priceCents ?? null,
          })),
        });
        if (chargeNow && validParticipants.length > 0) {
          const allWarnings: string[] = [];
          for (const p of validParticipants) {
            const trackPrice =
              isPatente && p.track
                ? prices.find((pr) => pr.tags.includes("patente") && pr.conditions.track === p.track && !pr.retiredOn)
                : undefined;
            const override = p.priceCents ?? defaultPriceCents;
            const result = await client.bookkeeping.submitOperation({
              orgSlug,
              recipeId: "iscrizione_corso_patente",
              idempotencyKey: crypto.randomUUID(),
              input: {
                member: p.partyId,
                course: course.id,
                date: value.startDate || today(),
                ...(isPatente && p.track ? { track: p.track } : {}),
                ...(trackPrice
                  ? { price: trackPrice.code }
                  : selectedTemplate?.defaultPriceCode
                    ? { price: selectedTemplate.defaultPriceCode }
                    : {}),
                ...(override !== undefined ? { overrideAmount: override } : {}),
              },
            });
            allWarnings.push(...result.warnings);
          }
          showWarnings([...new Set(allWarnings)]);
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
                {template.name} ({template.kind === "patente" ? m.crs_kind_patente() : m.crs_kind_standard()})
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
        {!isPatente && (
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
                setParticipants([...participants, { partyId: undefined, track: "", priceCents: undefined }])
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
                {isPatente && (
                  <Field>
                    <FieldLabel>{m.crs_track_optional()}</FieldLabel>
                    <NativeSelect
                      className="w-full"
                      value={p.track}
                      onChange={(event) =>
                        setParticipants(
                          participants.map((row, at) => (at === index ? { ...row, track: event.target.value } : row)),
                        )
                      }
                    >
                      <NativeSelectOption value="">{m.bk_choose()}</NativeSelectOption>
                      {PATENTE_TRACK_CODES.map((track) => {
                        const cents = trackPriceCents(track);
                        return (
                          <NativeSelectOption key={track} value={track}>
                            {optionLabel(track)}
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

function CourseRosterDialog({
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
  const [newTrack, setNewTrack] = useState("");
  const [newPriceCents, setNewPriceCents] = useState<number | undefined>(undefined);
  const [newChargeNow, setNewChargeNow] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const chargeNowId = useId();

  const detail = useQuery(orpc.courses.getCourse.queryOptions({ input: { orgSlug, id: course.id } }));
  const participants = detail.data?.participants ?? [];
  const isPatente = course.templateKind === "patente";
  const trackPriceOf = (track: string) =>
    prices.find((p) => p.tags.includes("patente") && p.conditions.track === track && !p.retiredOn);

  async function chargeParticipant(p: Participant) {
    setBusyId(p.id);
    try {
      const trackPrice = p.track ? trackPriceOf(p.track) : undefined;
      const override = p.priceCents ?? course.defaultPriceCents ?? undefined;
      const { warnings } = await client.bookkeeping.submitOperation({
        orgSlug,
        recipeId: "iscrizione_corso_patente",
        idempotencyKey: crypto.randomUUID(),
        input: {
          member: p.partyId,
          course: course.id,
          date: course.startDate || today(),
          ...(p.track ? { track: p.track } : {}),
          ...(trackPrice
            ? { price: trackPrice.code }
            : course.defaultPriceCode
              ? { price: course.defaultPriceCode }
              : {}),
          ...(override !== undefined ? { overrideAmount: override } : {}),
        },
      });
      await refresh();
      await detail.refetch();
      toast.success(m.crs_participant_charged());
      showWarnings(warnings);
    } catch (error) {
      showError(error);
    } finally {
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
      await client.courses.addParticipant({
        orgSlug,
        id: course.id,
        partyId: newPartyId,
        track: isPatente && newTrack ? (newTrack as (typeof PATENTE_TRACK_CODES)[number]) : null,
        priceCents: newPriceCents ?? null,
      });
      if (newChargeNow) {
        const trackPrice = isPatente && newTrack ? trackPriceOf(newTrack) : undefined;
        const override = newPriceCents ?? course.defaultPriceCents ?? undefined;
        const { warnings } = await client.bookkeeping.submitOperation({
          orgSlug,
          recipeId: "iscrizione_corso_patente",
          idempotencyKey: crypto.randomUUID(),
          input: {
            member: newPartyId,
            course: course.id,
            date: course.startDate || today(),
            ...(isPatente && newTrack ? { track: newTrack } : {}),
            ...(trackPrice
              ? { price: trackPrice.code }
              : course.defaultPriceCode
                ? { price: course.defaultPriceCode }
                : {}),
            ...(override !== undefined ? { overrideAmount: override } : {}),
          },
        });
        showWarnings(warnings);
      }
      await refresh();
      await detail.refetch();
      setNewPartyId(undefined);
      setNewTrack("");
      setNewPriceCents(undefined);
      setNewChargeNow(false);
      setAdding(false);
      toast.success(m.crs_participant_added());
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
          <Card>
            <CardContent className="grid gap-3 pt-4">
              <PartyPicker
                orgSlug={orgSlug}
                label={m.bk_field_member()}
                value={newPartyId}
                onChange={setNewPartyId}
                canAdd
              />
              {isPatente && (
                <Field>
                  <FieldLabel>{m.crs_track_optional()}</FieldLabel>
                  <NativeSelect className="w-full" value={newTrack} onChange={(e) => setNewTrack(e.target.value)}>
                    <NativeSelectOption value="">{m.bk_choose()}</NativeSelectOption>
                    {PATENTE_TRACK_CODES.map((track) => {
                      const pr = trackPriceOf(track);
                      return (
                        <NativeSelectOption key={track} value={track}>
                          {optionLabel(track)}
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
                      {p.track && <Badge variant="outline">{optionLabel(p.track)}</Badge>}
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
                            onClick={() => void chargeParticipant(p)}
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
