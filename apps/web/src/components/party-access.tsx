import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { FieldDescription, FieldGroup } from "@capp/ui/components/field";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Chips, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { accessLabel, roleLabel } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { Line, lines, type Profile } from "~/components/party-section.tsx";
import { client } from "~/lib/orpc.ts";

const grantSchema = z.object({ email: z.email() });

/** Who else acts for this person in the personal area: a parent for their child. */
export function GrantsCard({ orgSlug, profile }: { orgSlug: string; profile: Profile }) {
  const refresh = useRefreshBooks();
  const input = { orgSlug, id: profile.id };
  const act = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: { onChange: grantSchema },
    onSubmit: ({ value: { email }, formApi }) =>
      act
        .mutateAsync(() => client.directory.grantAccess({ ...input, email }))
        .then(() => formApi.reset())
        // Already said by the mutation's `onError`.
        .catch(() => undefined),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.dir_grants_title()}</h2>
        </CardTitle>
        <CardDescription>{m.dir_grants_hint()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {profile.grants.length > 0 && (
          <ul className={lines}>
            {profile.grants.map((grant) => (
              <Line key={grant.email} title={grant.name ?? grant.email} note={grant.name ? grant.email : undefined}>
                {grant.status === "invited" && <Badge variant="outline">{m.dir_access_invited()}</Badge>}
                <Button
                  variant="ghost"
                  disabled={act.isPending}
                  aria-label={m.dir_grant_remove_label({ name: grant.name ?? grant.email })}
                  onClick={() => act.mutate(() => client.directory.revokeGrant({ ...input, email: grant.email }))}
                >
                  {m.dir_grant_remove()}
                </Button>
              </Line>
            ))}
          </ul>
        )}
        <form onSubmit={submit(form)} noValidate>
          <FieldGroup>
            <form.AppField name="email">
              {(field) => <field.TextField label={m.dir_grant_email()} type="email" autoComplete="off" />}
            </form.AppField>
            <form.AppForm>
              <form.SubmitButton>{m.dir_grant_add()}</form.SubmitButton>
            </form.AppForm>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

const inviteSchema = z.object({ email: z.email(), role: z.string() });

/** Who may sign in as this person, and with what role. An admin grants up to member, instructor and auditor. */
export function AccessTab({
  orgSlug,
  profile,
  canGrantOwner,
}: {
  orgSlug: string;
  profile: Profile;
  canGrantOwner: boolean;
}) {
  const refresh = useRefreshBooks();
  const roles = canGrantOwner
    ? ["member", "instructor", "auditor", "admin", "owner"]
    : ["member", "instructor", "auditor"];
  const roleOptions = roles.map((value) => ({ value, label: roleLabel(value) }));
  const [revoking, setRevoking] = useState(false);
  const input = { orgSlug, id: profile.id };
  const act = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
    onError: showError,
    onSuccess: async () => {
      setRevoking(false);
      await refresh();
      toast.success(m.dir_saved());
    },
  });
  const { access } = profile;
  const staffRole = (value: string) => value as "owner" | "admin" | "instructor" | "auditor" | "member";
  // One form, two ways to send it: invite the address, or link the account that already has it.
  const invite = useAppForm({
    defaultValues: { email: profile.email ?? "", role: "member" },
    validators: { onChange: inviteSchema },
    onSubmitMeta: { link: false },
    onSubmit: ({ value: { email, role }, meta }) =>
      act
        .mutateAsync(() =>
          meta.link
            ? client.directory.linkExistingUser({ ...input, email })
            : client.directory.inviteStaff({ ...input, email, role: staffRole(role) }),
        )
        // Already said by the mutation's `onError`.
        .catch(() => undefined),
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{m.dir_profile_access()}</h2>
          </CardTitle>
          <CardDescription className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{accessLabel(access)}</span>
            {access.status === "invited" && (
              <span>
                {m.dir_invited_as({
                  email: access.email,
                  role: roleLabel(access.role),
                  date: formatDay(access.expiresAt.slice(0, 10)),
                })}
              </span>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {access.status === "none" && (
            <form onSubmit={submit(invite)} noValidate>
              <FieldGroup>
                <invite.AppField name="email">
                  {(field) => <field.TextField label={m.email_label()} type="email" />}
                </invite.AppField>
                <invite.AppField name="role">
                  {(field) => (
                    <Chips
                      label={m.role_label()}
                      options={roleOptions}
                      value={field.state.value}
                      onChange={field.handleChange}
                    />
                  )}
                </invite.AppField>
                <div className="flex flex-wrap gap-2">
                  <invite.AppForm>
                    <invite.SubmitButton>{m.dir_invite()}</invite.SubmitButton>
                  </invite.AppForm>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={act.isPending}
                    onClick={() => void invite.handleSubmit({ link: true })}
                  >
                    {m.dir_link_user()}
                  </Button>
                </div>
                <FieldDescription>{m.dir_invite_hint()}</FieldDescription>
              </FieldGroup>
            </form>
          )}

          {access.status === "invited" && (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={act.isPending}
                onClick={() => act.mutate(() => client.directory.resendStaffInvite(input))}
              >
                {m.dir_invite_resend()}
              </Button>
              <Button
                variant="ghost"
                disabled={act.isPending}
                onClick={() => act.mutate(() => client.directory.cancelStaffInvite(input))}
              >
                {m.dir_invite_cancel()}
              </Button>
            </div>
          )}

          {/* An admin manages member and auditor access only: an owner's or admin's is left alone. */}
          {access.status === "active" && (canGrantOwner || roles.includes(access.role)) && (
            <>
              <Chips
                label={m.role_label()}
                options={roleOptions}
                value={access.role}
                onChange={(next) =>
                  next !== access.role &&
                  act.mutate(() => client.directory.updateStaffRole({ ...input, role: staffRole(next) }))
                }
              />
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" onClick={() => setRevoking(true)}>
                  {m.dir_revoke()}
                </Button>
                <Button
                  variant="ghost"
                  disabled={act.isPending}
                  onClick={() => act.mutate(() => client.directory.unlinkUser(input))}
                >
                  {m.dir_unlink_user()}
                </Button>
              </div>
              <FieldDescription>{m.dir_unlink_hint()}</FieldDescription>
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={revoking} onOpenChange={setRevoking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.dir_revoke_title({ name: profile.displayName })}</DialogTitle>
            <DialogDescription>{m.dir_revoke_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevoking(false)}>
              {m.cancel()}
            </Button>
            <Button
              variant="destructive"
              disabled={act.isPending}
              onClick={() => act.mutate(() => client.directory.revokeStaffAccess(input))}
            >
              {m.dir_revoke()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
