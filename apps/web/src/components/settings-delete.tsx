import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { orpc } from "~/lib/orpc.ts";
import { ConfirmByName } from "./confirm-by-name.tsx";

export function DeleteOrganizationCard({ organization }: { organization: { id: string; name: string } }) {
  const { id: organizationId, name } = organization;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = async () => {
    const { error } = await authClient.organization.delete({ organizationId });
    if (error) {
      toast.error(translateDomainError(error, { fallback: m.org_delete_failed() }));
      return;
    }
    // Home sends people to their first organization: it must not find this one in the cache.
    queryClient.removeQueries({ queryKey: orpc.me.key() });
    await navigate({ to: "/" });
    toast.success(m.org_deleted({ name }));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.org_delete()}</h2>
        </CardTitle>
        <CardDescription>{m.org_delete_description()}</CardDescription>
      </CardHeader>
      <CardContent>
        <ConfirmByName
          name={name}
          action={m.org_delete()}
          title={m.org_delete_title({ name })}
          warning={m.org_delete_warning()}
          onConfirm={remove}
        />
      </CardContent>
    </Card>
  );
}
