import type { AppRouterClient } from "@capp/api";
import { m } from "@capp/i18n/messages";
import { FieldDescription, FieldGroup } from "@capp/ui/components/field";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Chips, RouteError, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { Catalog, InUse } from "~/components/catalog.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// The boats. What an outing was (a lesson, a cruise) is said on the outing, never here: the one
// thing kept about a boat beyond its name is whether the school charters it.

type Boat = Awaited<ReturnType<AppRouterClient["fleet"]["listBoats"]>>[number];

const boatsQuery = (orgSlug: string) => orpc.fleet.listBoats.queryOptions({ input: { orgSlug } });

export const Route = createFileRoute("/org/$orgSlug/fleet")({
  head: () => pageTitle(m.flt_title()),
  loader: ({ context: { queryClient }, params: { orgSlug } }) => queryClient.ensureQueryData(boatsQuery(orgSlug)),
  errorComponent: RouteError,
  component: FleetPage,
});

function FleetPage() {
  const { orgSlug } = Route.useParams();
  const { role } = Route.useRouteContext().organization;
  const { data: boats } = useSuspenseQuery(boatsQuery(orgSlug));
  return (
    <Catalog
      title={m.flt_title()}
      description={m.flt_description()}
      items={boats}
      hint={(boat) => [...(boat.chartered ? [m.flt_chartered()] : []), ...boat.tags].join(" · ")}
      // Mirrors the server policy (packages/core/src/rbac.ts); the server still enforces it.
      canManage={role === "owner" || role === "admin"}
    >
      {(boat, close) => <BoatForm orgSlug={orgSlug} boat={boat} onDone={close} />}
    </Catalog>
  );
}

const boatSchema = z.object({
  code: z.string().trim().min(1),
  name: z.string().trim().min(1),
  chartered: z.boolean(),
  tags: z.string(),
  active: z.boolean(),
});

function BoatForm({ orgSlug, boat, onDone }: { orgSlug: string; boat: Boat | undefined; onDone: () => void }) {
  const refresh = useRefreshBooks();
  const form = useAppForm({
    defaultValues: {
      code: boat?.code ?? "",
      name: boat?.name ?? "",
      chartered: boat?.chartered ?? false,
      tags: boat?.tags.join(", ") ?? "",
      active: boat?.active ?? true,
    },
    validators: { onChange: boatSchema },
    onSubmit: async ({ value: { tags, ...values } }) => {
      try {
        await client.fleet.saveBoat({
          orgSlug,
          ...(boat ? { id: boat.id } : {}),
          ...values,
          tags: tags.split(",").filter((tag) => tag.trim()),
        });
        await refresh();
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
        <form.AppField name="chartered">
          {(field) => (
            <Chips
              label={m.flt_ownership()}
              value={field.state.value ? "chartered" : "owned"}
              options={[
                { value: "owned", label: m.flt_owned() },
                { value: "chartered", label: m.flt_chartered() },
              ]}
              onChange={(value) => field.handleChange(value === "chartered")}
            />
          )}
        </form.AppField>
        <form.AppField name="tags">
          {(field) => (
            <>
              <field.TextField label={m.bk_prices_tags_field()} />
              <FieldDescription>{m.flt_tags_hint()}</FieldDescription>
            </>
          )}
        </form.AppField>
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
