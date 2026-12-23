import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@capp/ui/components/tabs";
import { cn } from "@capp/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, Users } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { Nothing, PageHeader, RouteError, row } from "~/components/bookkeeping.tsx";
import { CourseRosterDialog } from "~/components/course-roster.tsx";
import { InstantiateCourseForm } from "~/components/course-start-form.tsx";
import { TemplateForm } from "~/components/course-template-form.tsx";
import { type Course, coursesQuery, pickersQuery, pricesQuery, type Template, templatesQuery } from "~/lib/courses.ts";

// Course templates (what the school offers) and course instances/editions (specific runs with a
// start date, optional price override, and enrolled participants).

export const Route = createFileRoute("/org/$orgSlug/courses")({
  validateSearch: z.object({ tab: z.enum(["instances", "templates"]).optional() }),
  loader: ({ context: { queryClient }, params: { orgSlug } }) =>
    Promise.all([
      queryClient.ensureQueryData(coursesQuery(orgSlug)),
      queryClient.ensureQueryData(templatesQuery(orgSlug)),
      queryClient.ensureQueryData(pricesQuery(orgSlug)),
      queryClient.ensureQueryData(pickersQuery(orgSlug)),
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
  const { data: pickers } = useSuspenseQuery(pickersQuery(orgSlug));

  const [instantiating, setInstantiating] = useState<{ template?: Template } | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<{ template?: Template } | null>(null);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [activeTab, setActiveTab] = useState<"instances" | "templates">(tab);

  const priceAmountOf = (code: string | null) =>
    code ? prices.find((price) => price.code === code)?.grossAmountCents : undefined;
  const accountNameOf = (code: string | null) =>
    code ? (pickers.incomeAccounts.find((account) => account.code === code)?.name ?? null) : null;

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
                          {course.variants.length > 0 && (
                            <Badge variant="secondary">
                              {m.crs_variants_count({ count: String(course.variants.length) })}
                            </Badge>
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
                          {template.variants.length > 0 && (
                            <Badge variant="secondary">
                              {m.crs_variants_count({ count: String(template.variants.length) })}
                            </Badge>
                          )}
                        </ItemTitle>
                        <ItemDescription>
                          {[
                            template.code,
                            priceCents !== undefined ? formatCents(priceCents) : null,
                            accountNameOf(template.defaultAccountCode),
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
              incomeAccounts={pickers.incomeAccounts}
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
