import type { AppRouterClient } from "@capp/api";
import { PARTY_TAGS, segmentInput, type segmentRuleSchema } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Input } from "@capp/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { useStore } from "@tanstack/react-form";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ArrowLeft, Download, Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";
import { Nothing, PageHeader, RouteError, showError } from "~/components/bookkeeping.tsx";
import { byText, columnsOf, DataTable } from "~/components/data-table.tsx";
import { tagLabel } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { triggerFileDownload } from "~/lib/files.ts";
import { client, orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

type Rule = z.infer<typeof segmentRuleSchema>;
type SegmentValues = {
  /** The saved segment being changed; null for a new one. */
  id: string | null;
  name: string;
  description: string;
  matchMode: "all" | "any";
  rules: Rule[];
};
const NEW_SEGMENT: SegmentValues = { id: null, name: "", description: "", matchMode: "all", rules: [] };
type AudienceRow = Awaited<ReturnType<AppRouterClient["crm"]["previewSegment"]>>["rows"][number];
const column = columnsOf<AudienceRow>();

const Badges = ({ variant, labels }: { variant: "secondary" | "outline"; labels: string[] }) => (
  <span className="flex flex-wrap gap-1">
    {labels.map((label) => (
      <Badge key={label} variant={variant}>
        {label}
      </Badge>
    ))}
  </span>
);

export const Route = createFileRoute("/org/$orgSlug/directory/audiences")({
  head: () => pageTitle(m.crm_audiences_title()),
  beforeLoad: ({ context: { organization }, params: { orgSlug } }) => {
    if (organization.role === "instructor" || organization.role === "member") {
      throw redirect({
        to: "/org/$orgSlug",
        params: { orgSlug },
      });
    }
  },
  errorComponent: RouteError,
  component: AudiencesPage,
});

function AudiencesPage() {
  const { orgSlug } = Route.useParams();
  const { role } = Route.useRouteContext().organization;
  const officer = role === "owner" || role === "admin";
  const queryClient = useQueryClient();
  const segmentsOptions = orpc.crm.listSegments.queryOptions({ input: { orgSlug } });
  const segmentsQuery = useQuery(segmentsOptions);
  const templatesQuery = useQuery(orpc.courses.listTemplates.queryOptions({ input: { orgSlug } }));
  const coursesQuery = useQuery(orpc.courses.listCourses.queryOptions({ input: { orgSlug } }));
  const cardsQuery = useQuery(orpc.memberships.listCardTypes.queryOptions({ input: { orgSlug } }));
  const purposesQuery = useQuery(orpc.crm.listConsentPurposes.queryOptions({ input: { orgSlug } }));

  // The segment as it was opened: the form starts over from it.
  const [opened, setOpened] = useState(NEW_SEGMENT);
  const form = useAppForm({
    defaultValues: opened,
    onSubmit: async ({ value }) => {
      // Enter in a rule's box submits too, also for who can only look.
      if (!officer) return;
      const { id, ...segment } = value;
      try {
        const saved = await client.crm.saveSegment({
          orgSlug,
          ...(id ? { id } : {}),
          ...segment,
          description: segment.description.trim() || null,
        });
        openSegment({ ...value, id: saved.id });
        await queryClient.invalidateQueries({ queryKey: segmentsOptions.queryKey });
        toast.success(m.dir_saved());
      } catch (error) {
        showError(error);
      }
    },
  });
  const openSegment = (segment: SegmentValues) => {
    setOpened(segment);
    form.reset(segment);
  };
  const { id: segmentId, name, matchMode, rules } = useStore(form.store, (state) => state.values);
  const setRules = (update: (current: Rule[]) => Rule[]) => form.setFieldValue("rules", update);

  // Each preview reads the whole address book: it waits until whoever edits the rules stops.
  const [settled, setSettled] = useState({ matchMode, rules });
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ matchMode, rules }), 400);
    return () => clearTimeout(timer);
  }, [matchMode, rules]);
  const previewQuery = useQuery({
    queryKey: ["crm-preview", orgSlug, settled],
    queryFn: () => client.crm.previewSegment({ orgSlug, ...settled }),
    placeholderData: keepPreviousData,
    // A rule still being filled in is refused, and would be asked for again and again.
    enabled: segmentInput.shape.rules.safeParse(settled.rules).success,
  });

  const deleteSegment = useMutation({
    mutationFn: (id: string) => client.crm.deleteSegment({ orgSlug, id }),
    onError: showError,
    onSuccess: async () => {
      openSegment(NEW_SEGMENT);
      await queryClient.invalidateQueries({ queryKey: segmentsOptions.queryKey });
      toast.success(m.dir_saved());
    },
  });

  const exportCsv = async () => {
    try {
      const res = await client.crm.exportAudienceCsv({ orgSlug, matchMode, rules });
      triggerFileDownload(res.body);
    } catch (error) {
      showError(error);
    }
  };

  const exportXlsx = async () => {
    try {
      const res = await client.crm.exportAudienceXlsx({ orgSlug, matchMode, rules });
      triggerFileDownload(res.body);
    } catch (error) {
      showError(error);
    }
  };

  const templates = templatesQuery.data ?? [];
  const courses = coursesQuery.data ?? [];
  const cardTypes = cardsQuery.data ?? [];
  const purposes = purposesQuery.data ?? [];

  const defaultRule = (type: Rule["type"]): Rule => {
    switch (type) {
      case "course_template":
        return { type, operator: "attended", templateId: templates[0]?.id ?? "" };
      case "course_instance":
        return { type, operator: "attended", courseId: courses[0]?.id ?? "" };
      case "membership_card":
        return { type, operator: "has_active" };
      case "consent":
        return { type, purposeCode: purposes[0]?.code ?? "newsletter", granted: true };
      case "tag":
        return { type, operator: "has", tag: "member" };
      case "crm_tag":
        return { type, operator: "has", tag: "" };
      case "contact":
        return { type, channel: "email", present: true };
      case "kind":
        return { type, kind: "person" };
      case "initiative":
        return { type, contains: "" };
    }
  };

  const addRule = () => setRules((cur) => [...cur, defaultRule(templates.length > 0 ? "course_template" : "consent")]);
  const updateRule = (index: number, next: Rule) => setRules((cur) => cur.map((r, i) => (i === index ? next : r)));
  const removeRule = (index: number) => setRules((cur) => cur.filter((_, i) => i !== index));

  const matchedRows: AudienceRow[] = previewQuery.data?.rows ?? [];
  const columns = useMemo(
    () =>
      column.columns([
        column.accessor("displayName", {
          header: () => m.dir_col_name(),
          sortFn: byText,
          cell: ({ row }) => (
            <Link
              to="/org/$orgSlug/directory/$partyId"
              params={{ orgSlug, partyId: row.original.id }}
              className="flex min-h-10 items-center px-2 py-1 font-medium"
            >
              {row.original.displayName}
            </Link>
          ),
        }),
        column.accessor("preferredEmail", {
          header: () => m.crm_col_preferred_email(),
          sortFn: byText,
          cell: ({ row: { original } }) => (
            <span className="flex flex-wrap items-center gap-1.5">
              {original.preferredEmail ?? "—"}
              {original.loginEmail && original.preferredEmail && original.loginEmail !== original.preferredEmail && (
                <Badge variant="outline">{m.crm_diff_from_login()}</Badge>
              )}
            </span>
          ),
        }),
        column.accessor("preferredPhone", {
          header: () => m.crm_col_phone(),
          enableSorting: false,
          cell: (context) => <span className="whitespace-nowrap">{context.getValue() ?? "—"}</span>,
        }),
        column.display({
          id: "cards",
          header: () => m.crm_col_cards(),
          cell: ({ row }) => <Badges variant="secondary" labels={row.original.activeCards} />,
        }),
        column.display({
          id: "courses",
          header: () => m.crm_col_courses(),
          cell: ({ row }) => row.original.courses.join(", ") || "—",
        }),
        column.display({
          id: "consents",
          header: () => m.crm_col_consents(),
          cell: ({ row }) => (
            <Badges
              variant="outline"
              labels={row.original.grantedConsents.map(
                (code) => purposesQuery.data?.find((purpose) => purpose.code === code)?.name ?? code,
              )}
            />
          ),
        }),
      ]),
    [orgSlug, purposesQuery.data],
  );

  return (
    <>
      <div data-wide hidden />
      <PageHeader title={m.crm_audiences_title()} description={m.crm_audiences_description()}>
        <div className="flex flex-wrap gap-2">
          <Link to="/org/$orgSlug/directory" params={{ orgSlug }} className={buttonVariants({ variant: "outline" })}>
            <ArrowLeft aria-hidden /> {m.crm_back_to_directory()}
          </Link>
          <Button variant="outline" onClick={() => void exportCsv()}>
            <Download aria-hidden /> {m.crm_export_csv()}
          </Button>
          <Button variant="outline" onClick={() => void exportXlsx()}>
            <Download aria-hidden /> {m.crm_export_xlsx()}
          </Button>
        </div>
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="self-start">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle>
              <h2>{m.crm_saved_segments()}</h2>
            </CardTitle>
            {officer && (
              <Button variant="ghost" size="sm" onClick={() => openSegment(NEW_SEGMENT)}>
                <Plus aria-hidden /> {m.crm_new_segment()}
              </Button>
            )}
          </CardHeader>
          <CardContent className="grid gap-2">
            {(segmentsQuery.data ?? []).length === 0 ? (
              <p className="text-muted-foreground text-sm">{m.dir_none()}</p>
            ) : (
              (segmentsQuery.data ?? []).map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() =>
                    openSegment({
                      id: seg.id,
                      name: seg.name,
                      description: seg.description ?? "",
                      matchMode: seg.matchMode,
                      rules: seg.rules as Rule[],
                    })
                  }
                  className={`grid gap-0.5 rounded-lg border p-3 text-left text-sm transition-colors ${
                    segmentId === seg.id ? "border-primary bg-muted/50" : "hover:bg-muted/30"
                  }`}
                >
                  <span className="font-medium">{seg.name}</span>
                  {seg.description && <span className="text-muted-foreground text-xs">{seg.description}</span>}
                </button>
              ))
            )}
          </CardContent>
        </Card>

        <div className="grid gap-4">
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>{segmentId ? name || m.crm_new_segment() : m.crm_new_segment()}</h2>
              </CardTitle>
              <CardDescription>{m.crm_matched_count({ count: String(matchedRows.length) })}</CardDescription>
            </CardHeader>
            <CardContent>
              <form className="grid gap-4" onSubmit={submit(form)} noValidate>
                {officer && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <form.AppField name="name" validators={{ onChange: segmentInput.shape.name }}>
                      {(field) => <field.TextField label={m.crm_segment_name()} />}
                    </form.AppField>
                    <form.AppField name="description">
                      {(field) => <field.TextField label={m.crm_segment_description()} />}
                    </form.AppField>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <form.AppField name="matchMode">
                    {(field) => (
                      <NativeSelect
                        aria-label={m.crm_match_mode()}
                        value={field.state.value}
                        onChange={(e) => field.handleChange(e.target.value as "all" | "any")}
                        className="w-60"
                      >
                        <NativeSelectOption value="all">{m.crm_match_all()}</NativeSelectOption>
                        <NativeSelectOption value="any">{m.crm_match_any()}</NativeSelectOption>
                      </NativeSelect>
                    )}
                  </form.AppField>
                  <Button type="button" variant="outline" size="sm" onClick={addRule}>
                    <Plus aria-hidden /> {m.crm_add_rule()}
                  </Button>
                </div>

                <div className="grid gap-2">
                  {rules.map((rule, idx) => (
                    <div
                      key={`${rule.type}-${idx}`}
                      className="flex flex-wrap items-center gap-2 rounded-lg border p-3"
                    >
                      <NativeSelect
                        aria-label={m.crm_rule_type({ number: idx + 1 })}
                        value={rule.type}
                        onChange={(e) => updateRule(idx, defaultRule(e.target.value as Rule["type"]))}
                        className="w-44"
                      >
                        <NativeSelectOption value="course_template">{m.crm_rule_course_template()}</NativeSelectOption>
                        <NativeSelectOption value="course_instance">{m.crm_rule_course_instance()}</NativeSelectOption>
                        <NativeSelectOption value="membership_card">{m.crm_rule_membership_card()}</NativeSelectOption>
                        <NativeSelectOption value="consent">{m.crm_rule_consent()}</NativeSelectOption>
                        <NativeSelectOption value="tag">{m.crm_rule_tag()}</NativeSelectOption>
                        <NativeSelectOption value="crm_tag">{m.crm_rule_crm_tag()}</NativeSelectOption>
                        <NativeSelectOption value="contact">{m.crm_rule_contact()}</NativeSelectOption>
                        <NativeSelectOption value="kind">{m.crm_rule_kind()}</NativeSelectOption>
                        <NativeSelectOption value="initiative">{m.crm_rule_initiative()}</NativeSelectOption>
                      </NativeSelect>

                      {rule.type === "course_template" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.operator}
                            onChange={(e) =>
                              updateRule(idx, { ...rule, operator: e.target.value as "attended" | "not_attended" })
                            }
                            className="w-36"
                          >
                            <NativeSelectOption value="attended">{m.crm_op_attended()}</NativeSelectOption>
                            <NativeSelectOption value="not_attended">{m.crm_op_not_attended()}</NativeSelectOption>
                          </NativeSelect>
                          <NativeSelect
                            aria-label={m.crm_rule_course_template()}
                            value={rule.templateId}
                            onChange={(e) => updateRule(idx, { ...rule, templateId: e.target.value })}
                            className="w-48"
                          >
                            <NativeSelectOption value="">—</NativeSelectOption>
                            {templates.map((t) => (
                              <NativeSelectOption key={t.id} value={t.id}>
                                {t.name}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                          <Input
                            type="number"
                            placeholder={m.crm_any_year()}
                            value={rule.year ?? ""}
                            onChange={(e) =>
                              updateRule(idx, {
                                ...rule,
                                year: e.target.value ? Number(e.target.value) : undefined,
                              })
                            }
                            className="w-28"
                          />
                        </>
                      )}

                      {rule.type === "course_instance" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.operator}
                            onChange={(e) =>
                              updateRule(idx, { ...rule, operator: e.target.value as "attended" | "not_attended" })
                            }
                            className="w-36"
                          >
                            <NativeSelectOption value="attended">{m.crm_op_attended()}</NativeSelectOption>
                            <NativeSelectOption value="not_attended">{m.crm_op_not_attended()}</NativeSelectOption>
                          </NativeSelect>
                          <NativeSelect
                            aria-label={m.crm_rule_course_instance()}
                            value={rule.courseId}
                            onChange={(e) => updateRule(idx, { ...rule, courseId: e.target.value })}
                            className="w-56"
                          >
                            <NativeSelectOption value="">—</NativeSelectOption>
                            {courses.map((c) => (
                              <NativeSelectOption key={c.id} value={c.id}>
                                {c.name}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                        </>
                      )}

                      {rule.type === "membership_card" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.operator}
                            onChange={(e) =>
                              updateRule(idx, {
                                ...rule,
                                operator: e.target.value as "has_active" | "has_any" | "missing",
                              })
                            }
                            className="w-48"
                          >
                            <NativeSelectOption value="has_active">{m.crm_op_has_active()}</NativeSelectOption>
                            <NativeSelectOption value="has_any">{m.crm_op_has_any()}</NativeSelectOption>
                            <NativeSelectOption value="missing">{m.crm_op_missing()}</NativeSelectOption>
                          </NativeSelect>
                          <NativeSelect
                            aria-label={m.crm_rule_membership_card()}
                            value={rule.cardType ?? ""}
                            onChange={(e) => updateRule(idx, { ...rule, cardType: e.target.value || undefined })}
                            className="w-40"
                          >
                            <NativeSelectOption value="">{m.crm_any_card()}</NativeSelectOption>
                            {cardTypes.map((c) => (
                              <NativeSelectOption key={c.code} value={c.code}>
                                {c.name}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                          <Input
                            type="number"
                            placeholder={m.crm_any_year()}
                            value={rule.seasonYear ?? ""}
                            onChange={(e) =>
                              updateRule(idx, {
                                ...rule,
                                seasonYear: e.target.value ? Number(e.target.value) : undefined,
                              })
                            }
                            className="w-28"
                          />
                        </>
                      )}

                      {rule.type === "consent" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_consent()}
                            value={rule.purposeCode}
                            onChange={(e) => updateRule(idx, { ...rule, purposeCode: e.target.value })}
                            className="w-56"
                          >
                            {purposes.map((p) => (
                              <NativeSelectOption key={p.code} value={p.code}>
                                {p.name}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.granted ? "true" : "false"}
                            onChange={(e) => updateRule(idx, { ...rule, granted: e.target.value === "true" })}
                            className="w-36"
                          >
                            <NativeSelectOption value="true">{m.crm_op_granted()}</NativeSelectOption>
                            <NativeSelectOption value="false">{m.crm_op_revoked()}</NativeSelectOption>
                          </NativeSelect>
                        </>
                      )}

                      {rule.type === "tag" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.operator}
                            onChange={(e) =>
                              updateRule(idx, { ...rule, operator: e.target.value as "has" | "not_has" })
                            }
                            className="w-36"
                          >
                            <NativeSelectOption value="has">{m.crm_op_has()}</NativeSelectOption>
                            <NativeSelectOption value="not_has">{m.crm_op_not_has()}</NativeSelectOption>
                          </NativeSelect>
                          <NativeSelect
                            aria-label={m.crm_rule_tag()}
                            value={rule.tag}
                            onChange={(e) => updateRule(idx, { ...rule, tag: e.target.value })}
                            className="w-40"
                          >
                            {PARTY_TAGS.map((tag) => (
                              <NativeSelectOption key={tag} value={tag}>
                                {tagLabel(tag)}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                        </>
                      )}

                      {rule.type === "crm_tag" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.operator}
                            onChange={(e) =>
                              updateRule(idx, { ...rule, operator: e.target.value as "has" | "not_has" })
                            }
                            className="w-36"
                          >
                            <NativeSelectOption value="has">{m.crm_op_has()}</NativeSelectOption>
                            <NativeSelectOption value="not_has">{m.crm_op_not_has()}</NativeSelectOption>
                          </NativeSelect>
                          <Input
                            aria-label={m.crm_rule_crm_tag()}
                            value={rule.tag}
                            placeholder="regata"
                            onChange={(e) => updateRule(idx, { ...rule, tag: e.target.value })}
                            className="w-40"
                          />
                        </>
                      )}

                      {rule.type === "contact" && (
                        <>
                          <NativeSelect
                            aria-label={m.crm_rule_contact()}
                            value={rule.channel}
                            onChange={(e) => updateRule(idx, { ...rule, channel: e.target.value as "email" | "phone" })}
                            className="w-32"
                          >
                            <NativeSelectOption value="email">{m.email_label()}</NativeSelectOption>
                            <NativeSelectOption value="phone">{m.dir_phone()}</NativeSelectOption>
                          </NativeSelect>
                          <NativeSelect
                            aria-label={m.crm_rule_operator()}
                            value={rule.present ? "true" : "false"}
                            onChange={(e) => updateRule(idx, { ...rule, present: e.target.value === "true" })}
                            className="w-36"
                          >
                            <NativeSelectOption value="true">{m.crm_op_present()}</NativeSelectOption>
                            <NativeSelectOption value="false">{m.crm_op_absent()}</NativeSelectOption>
                          </NativeSelect>
                        </>
                      )}

                      {rule.type === "kind" && (
                        <NativeSelect
                          aria-label={m.crm_rule_kind()}
                          value={rule.kind}
                          onChange={(e) =>
                            updateRule(idx, { ...rule, kind: e.target.value as "person" | "organization" })
                          }
                          className="w-40"
                        >
                          <NativeSelectOption value="person">{m.dir_kind_person()}</NativeSelectOption>
                          <NativeSelectOption value="organization">{m.dir_kind_organization()}</NativeSelectOption>
                        </NativeSelect>
                      )}

                      {rule.type === "initiative" && (
                        <Input
                          aria-label={m.crm_rule_initiative()}
                          value={rule.contains}
                          placeholder="Patente"
                          onChange={(e) => updateRule(idx, { ...rule, contains: e.target.value })}
                          className="w-48"
                        />
                      )}

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={m.bk_remove_row()}
                        onClick={() => removeRule(idx)}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  ))}
                </div>

                {officer && (
                  <div className="flex flex-wrap gap-2">
                    <form.AppForm>
                      <form.SubmitButton>
                        <Save aria-hidden /> {m.crm_save_segment()}
                      </form.SubmitButton>
                    </form.AppForm>
                    {segmentId && (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={deleteSegment.isPending}
                        onClick={() => void deleteSegment.mutate(segmentId)}
                      >
                        <Trash2 aria-hidden /> {m.crm_delete_segment()}
                      </Button>
                    )}
                  </div>
                )}
              </form>
            </CardContent>
          </Card>
        </div>
      </div>

      {matchedRows.length === 0 ? (
        <Nothing>{m.bk_people_none()}</Nothing>
      ) : (
        <DataTable
          caption={m.crm_matched_count({ count: String(matchedRows.length) })}
          columns={columns}
          data={matchedRows}
          rowId={(row) => row.id}
        />
      )}
    </>
  );
}
