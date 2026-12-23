import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Avatar, AvatarFallback } from "@capp/ui/components/avatar";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Separator } from "@capp/ui/components/separator";
import { Skeleton } from "@capp/ui/components/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { PageHeader } from "~/components/bookkeeping.tsx";
import { roleLabel } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { ApiKeysCard } from "~/components/settings-api-keys.tsx";
import { CardTypesCard } from "~/components/settings-card-types.tsx";
import { BankTransferCard, IdentityCard, LegalDocsCard, PublicJoinLinkCard } from "~/components/settings-club.tsx";
import { ConsentPurposesCard } from "~/components/settings-consents.tsx";
import { DeleteOrganizationCard } from "~/components/settings-delete.tsx";
import { orpc } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/settings")({ component: SettingsPage });

const nameSchema = z.object({ name: z.string().trim().min(2).max(60) });

const roleSchema = z.enum(["member", "instructor", "admin", "auditor"]);

const inviteSchema = z.object({ email: z.email(), role: roleSchema });

function SettingsPage() {
  const { organization } = Route.useRouteContext();
  const organizationId = organization.id;
  const orgSlug = organization.slug;
  const canManage = organization.role === "owner" || organization.role === "admin";
  const queryClient = useQueryClient();
  const router = useRouter();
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

  const invite = useAppForm({
    defaultValues: { email: "", role: "member" as z.infer<typeof roleSchema> },
    validators: { onChange: inviteSchema },
    onSubmit: async ({ value, formApi }) => {
      const { error } = await authClient.organization.inviteMember({ ...value, organizationId });
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.invite_failed() }));
        return;
      }
      formApi.reset();
      toast.success(m.invite_sent({ email: value.email }));
      await queryClient.invalidateQueries({ queryKey });
    },
  });

  async function revoke(invitationId: string) {
    const { error } = await authClient.organization.cancelInvitation({ invitationId });
    if (error) toast.error(translateDomainError(error, { fallback: m.invite_revoke_failed() }));
    await queryClient.invalidateQueries({ queryKey });
  }

  return (
    <>
      <PageHeader title={m.settings_title()} description={m.settings_description({ name: organization.name })} />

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

      {canManage && <IdentityCard orgSlug={orgSlug} />}
      {canManage && <BankTransferCard orgSlug={orgSlug} />}
      {canManage && <LegalDocsCard orgSlug={orgSlug} />}
      {canManage && <CardTypesCard orgSlug={orgSlug} />}
      {canManage && <ConsentPurposesCard orgSlug={orgSlug} />}
      {canManage && <PublicJoinLinkCard orgSlug={orgSlug} />}
      {canManage && <ApiKeysCard orgSlug={orgSlug} />}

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
              <form
                onSubmit={submit(invite)}
                noValidate
                className="grid gap-4 sm:grid-cols-[1fr_9rem_auto] sm:items-start"
              >
                <invite.AppField name="email">
                  {(field) => (
                    <field.TextField label={m.invite_email_label()} type="email" placeholder="teammate@example.com" />
                  )}
                </invite.AppField>
                <invite.AppField name="role">
                  {(field) => (
                    <Field>
                      <FieldLabel htmlFor="role">{m.role_label()}</FieldLabel>
                      <NativeSelect
                        id="role"
                        className="w-full"
                        value={field.state.value}
                        onChange={(event) => field.handleChange(roleSchema.parse(event.target.value))}
                      >
                        {roleSchema.options
                          .filter((role) => role !== "admin" || organization.role === "owner")
                          .map((role) => (
                            <NativeSelectOption key={role} value={role}>
                              {roleLabel(role)}
                            </NativeSelectOption>
                          ))}
                      </NativeSelect>
                    </Field>
                  )}
                </invite.AppField>
                <invite.AppForm>
                  <invite.SubmitButton className="sm:mt-[1.375rem]">{m.invite_submit()}</invite.SubmitButton>
                </invite.AppForm>
              </form>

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

      {organization.role === "owner" && <DeleteOrganizationCard organization={organization} />}
    </>
  );
}
