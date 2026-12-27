import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { createFileRoute } from "@tanstack/react-router";
import { Nothing, PageHeader } from "~/components/bookkeeping.tsx";
import { requirePerson, usePersonal } from "~/components/personal.tsx";
import { pageTitle } from "~/lib/page-title.ts";

export const Route = createFileRoute("/org/$orgSlug/me/courses")({
  head: () => pageTitle(m.portal_tab_courses()),
  beforeLoad: requirePerson,
  component: CoursesPage,
});

function CoursesPage() {
  const { data } = usePersonal();
  return (
    <>
      <PageHeader
        title={m.portal_tab_courses()}
        description={data.outingsLeft > 0 ? m.crs_outings_left({ count: data.outingsLeft }) : undefined}
      />
      {data.enrollments.length === 0 ? (
        <Nothing>{m.portal_courses_empty()}</Nothing>
      ) : (
        <ul className="grid gap-2">
          {data.enrollments.map((enrollment) => (
            <li key={enrollment.id}>
              <Item variant="outline">
                <ItemContent>
                  <ItemTitle>{enrollment.courseName}</ItemTitle>
                  <ItemDescription>
                    {[
                      enrollment.startDate ? formatDay(enrollment.startDate) : null,
                      enrollment.variantName ?? enrollment.variant,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </ItemDescription>
                </ItemContent>
              </Item>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
