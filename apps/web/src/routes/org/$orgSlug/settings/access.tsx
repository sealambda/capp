import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Avatar, AvatarFallback } from "@capp/ui/components/avatar";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@capp/ui/components/item";
import { Separator } from "@capp/ui/components/separator";
import { Skeleton } from "@capp/ui/components/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { roleLabel } from "~/components/directory.tsx";
import { ApiKeysCard } from "~/components/settings-api-keys.tsx";
import { isOfficer } from "~/lib/areas.ts";

// Who can get into the club's data: people with a login, and programs with a key.

export const Route = createFileRoute("/org/$orgSlug/settings/access")({ component: AccessSettings });

function AccessSettings() {
  const { organization } = Route.useRouteContext();
  const organizationId = organization.id;
  const orgSlug = organization.slug;
  const canManage = isOfficer(organization.role);
  const queryClient = useQueryClient();
  const queryKey = ["organization", organizationId];
  const { data: details } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await authClient.organization.getFullOrganization({ query: { organizationId } });
      if (error || !data) throw new Error(translateDomainError(error, { fallback: m.org_load_failed() }));
      return data;
    },
  });
  const pending = details?.invitations.filter((invitation) => invitation.status === "pending") ?? [];

  async function revoke(invitationId: string) {
    const { error } = await authClient.organization.cancelInvitation({ invitationId });
    if (error) toast.error(translateDomainError(error, { fallback: m.invite_revoke_failed() }));
    await queryClient.invalidateQueries({ queryKey });
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{m.members_title()}</h2>
          </CardTitle>
          <CardDescription>{m.members_description()}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6">
          {details ? (
            <ul className="grid gap-2">
              {details.members.map((member) => (
                <li key={member.id}>
                  <Item variant="outline">
                    <ItemMedia>
                      <Avatar aria-hidden>
                        <AvatarFallback>{member.user.name.slice(0, 1).toUpperCase()}</AvatarFallback>
                      </Avatar>
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{member.user.name}</ItemTitle>
                      <ItemDescription>{member.user.email}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Badge variant="secondary">{roleLabel(member.role)}</Badge>
                    </ItemActions>
                  </Item>
                </li>
              ))}
            </ul>
          ) : (
            <div className="grid gap-3" role="status" aria-label={m.members_loading()}>
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
            </div>
          )}

          {canManage && (
            <>
              <Separator />
              <p className="text-muted-foreground text-sm">
                {m.invite_from_directory()}{" "}
                <Link to="/org/$orgSlug/directory" params={{ orgSlug }} className="underline">
                  {m.dir_title()}
                </Link>
              </p>

              {pending.length > 0 && (
                <ul className="grid gap-2" aria-label={m.invites_pending_label()}>
                  {pending.map((invitation) => (
                    <li key={invitation.id}>
                      <Item variant="outline">
                        <ItemContent>
                          <ItemTitle>{invitation.email}</ItemTitle>
                        </ItemContent>
                        <ItemActions>
                          <Badge variant="outline">{m.invite_pending({ role: roleLabel(invitation.role) })}</Badge>
                          <Button variant="ghost" size="sm" onClick={() => void revoke(invitation.id)}>
                            {m.invite_revoke()}
                          </Button>
                        </ItemActions>
                      </Item>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>
      {canManage && <ApiKeysCard orgSlug={orgSlug} />}
    </>
  );
}
