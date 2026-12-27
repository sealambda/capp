import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { FieldGroup } from "@capp/ui/components/field";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { submit, useAppForm } from "~/components/form.tsx";
import { ClubCard } from "~/components/settings-club.tsx";
import { DeleteOrganizationCard } from "~/components/settings-delete.tsx";
import { isOfficer } from "~/lib/areas.ts";
import { orpc } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/settings/")({ component: GeneralSettings });

const nameSchema = z.object({ name: z.string().trim().min(2).max(60) });

function GeneralSettings() {
  const { organization } = Route.useRouteContext();
  const organizationId = organization.id;
  const orgSlug = organization.slug;
  const canManage = isOfficer(organization.role);
  const queryClient = useQueryClient();
  const router = useRouter();
  const general = useAppForm({
    defaultValues: { name: organization.name },
    validators: { onChange: nameSchema },
    onSubmit: async ({ value }) => {
      const { error } = await authClient.organization.update({ organizationId, data: nameSchema.parse(value) });
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.org_update_failed() }));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: orpc.me.key() });
      await router.invalidate();
      toast.success(m.org_updated());
    },
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{m.settings_general()}</h2>
          </CardTitle>
          <CardDescription>{canManage ? m.settings_general_description() : m.settings_read_only()}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit(general)} noValidate className="sm:max-w-sm">
            <FieldGroup>
              <general.AppField name="name">
                {(field) => <field.TextField label={m.org_name_label()} disabled={!canManage} />}
              </general.AppField>
              {canManage && (
                <general.AppForm>
                  <general.SubmitButton className="self-start">{m.save_changes()}</general.SubmitButton>
                </general.AppForm>
              )}
            </FieldGroup>
          </form>
        </CardContent>
      </Card>

      {canManage && <ClubCard orgSlug={orgSlug} />}
      {organization.role === "owner" && <DeleteOrganizationCard organization={organization} />}
    </>
  );
}
