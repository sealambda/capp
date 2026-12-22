import { authClient } from "@capp/auth/client";
import { API_KEY_SCOPES } from "@capp/core";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Avatar, AvatarFallback } from "@capp/ui/components/avatar";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Separator } from "@capp/ui/components/separator";
import { Skeleton } from "@capp/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { Copy, ExternalLink, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { PageHeader, showError } from "~/components/bookkeeping.tsx";
import { roleLabel } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/settings")({ component: SettingsPage });

const nameSchema = z.object({ name: z.string().trim().min(2).max(60) });
const roleSchema = z.enum(["member", "instructor", "admin", "auditor"]);
const inviteSchema = z.object({ email: z.email(), role: roleSchema });
const bankSchema = z.object({
  iban: z.string().trim().max(40),
  accountHolder: z.string().trim().max(120),
  bankName: z.string().trim().max(120),
});
const optionalHttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || /^https?:\/\/.+/i.test(v));
const legalDocsSchema = z.object({
  statuteUrl: optionalHttpUrl,
  privacyPolicyUrl: optionalHttpUrl,
});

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

      {canManage && <BankTransferCard orgSlug={orgSlug} />}
      {canManage && <LegalDocsCard orgSlug={orgSlug} />}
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
    </>
  );
}

function BankTransferCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.getBankTransferSettings.queryOptions({ input: { orgSlug } });
  const { data } = useQuery(options);
  const save = useMutation({
    mutationFn: (values: z.infer<typeof bankSchema>) =>
      client.memberships.updateBankTransferSettings({ orgSlug, ...values }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });

  if (!data) return null;
  return (
    <BankTransferForm
      initial={{
        iban: data.iban ?? "",
        accountHolder: data.accountHolder ?? "",
        bankName: data.bankName ?? "",
      }}
      onSave={(values) => save.mutateAsync(values)}
    />
  );
}

function BankTransferForm({
  initial,
  onSave,
}: {
  initial: z.infer<typeof bankSchema>;
  onSave: (values: z.infer<typeof bankSchema>) => Promise<unknown>;
}) {
  const form = useAppForm({
    defaultValues: initial,
    validators: { onChange: bankSchema },
    onSubmit: async ({ value }) => {
      await onSave(bankSchema.parse(value));
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_bank_title()}</h2>
        </CardTitle>
        <CardDescription>{m.settings_bank_description()}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit(form)} noValidate className="sm:max-w-md">
          <FieldGroup>
            <form.AppField name="iban">
              {(field) => <field.TextField label={m.portal_iban()} placeholder="IT60X0542811101000000123456" />}
            </form.AppField>
            <form.AppField name="accountHolder">
              {(field) => <field.TextField label={m.settings_bank_holder()} />}
            </form.AppField>
            <form.AppField name="bankName">
              {(field) => <field.TextField label={m.settings_bank_name()} />}
            </form.AppField>
            <form.AppForm>
              <form.SubmitButton className="self-start">{m.save_changes()}</form.SubmitButton>
            </form.AppForm>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function LegalDocsCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.getLegalDocsSettings.queryOptions({ input: { orgSlug } });
  const { data } = useQuery(options);
  const save = useMutation({
    mutationFn: (values: z.infer<typeof legalDocsSchema>) =>
      client.memberships.updateLegalDocsSettings({ orgSlug, ...values }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });

  if (!data) return null;
  return (
    <LegalDocsForm
      initial={{
        statuteUrl: data.statuteUrl ?? "",
        privacyPolicyUrl: data.privacyPolicyUrl ?? "",
      }}
      onSave={(values) => save.mutateAsync(values)}
    />
  );
}

function LegalDocsForm({
  initial,
  onSave,
}: {
  initial: z.infer<typeof legalDocsSchema>;
  onSave: (values: z.infer<typeof legalDocsSchema>) => Promise<unknown>;
}) {
  const form = useAppForm({
    defaultValues: initial,
    validators: { onChange: legalDocsSchema },
    onSubmit: async ({ value }) => {
      await onSave(legalDocsSchema.parse(value));
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_legal_docs_title()}</h2>
        </CardTitle>
        <CardDescription>{m.settings_legal_docs_description()}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit(form)} noValidate className="sm:max-w-md">
          <FieldGroup>
            <form.AppField name="statuteUrl">
              {(field) => (
                <field.TextField
                  label={m.settings_statute_url()}
                  type="url"
                  placeholder="https://example.org/statuto"
                />
              )}
            </form.AppField>
            <form.AppField name="privacyPolicyUrl">
              {(field) => (
                <field.TextField
                  label={m.settings_privacy_url()}
                  type="url"
                  placeholder="https://example.org/privacy"
                />
              )}
            </form.AppField>
            <form.AppForm>
              <form.SubmitButton className="self-start">{m.save_changes()}</form.SubmitButton>
            </form.AppForm>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function PublicJoinLinkCard({ orgSlug }: { orgSlug: string }) {
  const joinPath = `/join/${orgSlug}`;
  const fullUrl = typeof window !== "undefined" ? `${window.location.origin}${joinPath}` : joinPath;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_join_link_title()}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <Input
          value={fullUrl}
          readOnly
          aria-label={m.settings_join_link_title()}
          className="max-w-md font-mono text-xs"
        />
        <Button
          variant="outline"
          onClick={() => {
            void navigator.clipboard.writeText(fullUrl);
            toast.success(m.copied());
          }}
        >
          <Copy aria-hidden /> {m.settings_api_key_copy()}
        </Button>
        <Link to="/join/$orgSlug" params={{ orgSlug }} className={buttonVariants({ variant: "outline" })}>
          <ExternalLink aria-hidden /> {m.settings_open_join()}
        </Link>
      </CardContent>
    </Card>
  );
}

function ApiKeysCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.listApiKeys.queryOptions({ input: { orgSlug } });
  const { data: keys } = useQuery(options);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["membership:request:create", "bk:prices:read"]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      client.memberships.createApiKey({
        orgSlug,
        name: name.trim(),
        scopes: scopes as ("membership:request:create" | "bk:prices:read")[],
      }),
    onError: showError,
    onSuccess: async (result) => {
      setCreatedToken(result.token);
      setName("");
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
    },
  });

  const revokeMut = useMutation({
    mutationFn: (keyId: string) => client.memberships.revokeApiKey({ orgSlug, keyId }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });

  const toggleScope = (scope: string) => {
    setScopes((current) => (current.includes(scope) ? current.filter((s) => s !== scope) : [...current, scope]));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_api_keys_title()}</h2>
        </CardTitle>
        <CardDescription>{m.settings_api_keys_description()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {createdToken && (
          <Alert>
            <AlertTitle>{m.settings_api_key_copy_once()}</AlertTitle>
            <AlertDescription className="mt-2 flex flex-wrap items-center gap-2">
              <code className="break-all rounded bg-muted px-2 py-1 text-xs">{createdToken}</code>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(createdToken);
                  toast.success(m.copied());
                }}
              >
                <Copy aria-hidden /> {m.settings_api_key_copy()}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 rounded-lg border p-3 sm:max-w-md">
          <Field>
            <FieldLabel htmlFor="api-key-name">{m.settings_api_key_name()}</FieldLabel>
            <Input
              id="api-key-name"
              placeholder="example.com worker"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className="grid gap-2">
            {API_KEY_SCOPES.map((scope) => (
              <label key={scope} htmlFor={`api-scope-${scope}`} className="flex items-center gap-2 text-sm">
                <Checkbox
                  id={`api-scope-${scope}`}
                  checked={scopes.includes(scope)}
                  onCheckedChange={() => toggleScope(scope)}
                />
                <span className="font-mono text-xs">{scope}</span>
              </label>
            ))}
          </div>
          <Button
            className="justify-self-start"
            disabled={name.trim().length < 2 || scopes.length === 0 || createMut.isPending}
            onClick={() => void createMut.mutate()}
          >
            {m.settings_api_key_create()}
          </Button>
        </div>

        {keys && keys.length > 0 && (
          <ul className="grid gap-2">
            {keys.map((key) => (
              <li key={key.id}>
                <Item variant="outline">
                  <ItemContent>
                    <ItemTitle className="flex flex-wrap items-center gap-2">
                      <span>{key.name}</span>
                      <code className="text-muted-foreground text-xs">{key.keyPrefix}...</code>
                      {key.revokedAt && <Badge variant="outline">{m.settings_api_key_revoked()}</Badge>}
                    </ItemTitle>
                    <ItemDescription className="flex flex-wrap gap-1">
                      {key.scopes.map((scope) => (
                        <Badge key={scope} variant="secondary" className="font-mono text-xs">
                          {scope}
                        </Badge>
                      ))}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {!key.revokedAt && (
                      <Button variant="ghost" size="sm" onClick={() => void revokeMut.mutate(key.id)}>
                        <Trash2 aria-hidden /> {m.settings_api_key_revoke()}
                      </Button>
                    )}
                  </ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ConsentPurposesCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.crm.listConsentPurposes.queryOptions({ input: { orgSlug, activeOnly: false } });
  const { data: purposes } = useQuery(options);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [channel, setChannel] = useState<"email" | "phone" | "media" | "other">("email");
  const [showOnJoinForm, setShowOnJoinForm] = useState(true);
  const [showInPortal, setShowInPortal] = useState(true);

  const save = useMutation({
    mutationFn: (payload: Parameters<typeof client.crm.saveConsentPurpose>[0]) =>
      client.crm.saveConsentPurpose(payload),
    onError: showError,
    onSuccess: async () => {
      setCode("");
      setName("");
      setDescription("");
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.crm_consent_settings_title()}</h2>
        </CardTitle>
        <CardDescription>{m.crm_consent_settings_description()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ul className="grid gap-2">
          {(purposes ?? []).map((p) => (
            <li key={p.id}>
              <Item variant="outline">
                <ItemContent>
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    <span>{p.name}</span>
                    <code className="text-muted-foreground text-xs">{p.code}</code>
                    <Badge variant="outline">{p.channel}</Badge>
                    {!p.active && <Badge variant="secondary">{m.settings_inactive()}</Badge>}
                  </ItemTitle>
                  {p.description && <ItemDescription>{p.description}</ItemDescription>}
                </ItemContent>
                <ItemActions className="flex flex-wrap items-center gap-3 text-xs">
                  <label htmlFor={`cp-join-${p.id}`} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`cp-join-${p.id}`}
                      checked={p.showOnJoinForm}
                      onCheckedChange={(v) =>
                        save.mutate({
                          orgSlug,
                          id: p.id,
                          code: p.code,
                          name: p.name,
                          description: p.description,
                          channel: p.channel,
                          showOnJoinForm: Boolean(v),
                          showInPortal: p.showInPortal,
                          sortOrder: p.sortOrder,
                          active: p.active,
                        })
                      }
                    />
                    <span>{m.crm_purpose_show_join()}</span>
                  </label>
                  <label htmlFor={`cp-portal-${p.id}`} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`cp-portal-${p.id}`}
                      checked={p.showInPortal}
                      onCheckedChange={(v) =>
                        save.mutate({
                          orgSlug,
                          id: p.id,
                          code: p.code,
                          name: p.name,
                          description: p.description,
                          channel: p.channel,
                          showOnJoinForm: p.showOnJoinForm,
                          showInPortal: Boolean(v),
                          sortOrder: p.sortOrder,
                          active: p.active,
                        })
                      }
                    />
                    <span>{m.crm_purpose_show_portal()}</span>
                  </label>
                </ItemActions>
              </Item>
            </li>
          ))}
        </ul>

        <Separator />
        <div className="grid gap-3 sm:max-w-xl">
          <div className="grid gap-2 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="cp-code">{m.crm_purpose_code()}</FieldLabel>
              <Input
                id="cp-code"
                placeholder="regatta_alerts"
                value={code}
                onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="cp-name">{m.crm_purpose_name()}</FieldLabel>
              <Input id="cp-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cp-channel">{m.crm_purpose_channel()}</FieldLabel>
              <NativeSelect
                id="cp-channel"
                value={channel}
                onChange={(e) => setChannel(e.target.value as "email" | "phone" | "media" | "other")}
              >
                <NativeSelectOption value="email">Email</NativeSelectOption>
                <NativeSelectOption value="phone">Phone</NativeSelectOption>
                <NativeSelectOption value="media">Media</NativeSelectOption>
                <NativeSelectOption value="other">Other</NativeSelectOption>
              </NativeSelect>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="cp-desc">{m.crm_purpose_description()}</FieldLabel>
            <Input id="cp-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-4 text-sm">
            <label htmlFor="cp-new-join" className="flex items-center gap-2">
              <Checkbox
                id="cp-new-join"
                checked={showOnJoinForm}
                onCheckedChange={(v) => setShowOnJoinForm(Boolean(v))}
              />
              <span>{m.crm_purpose_show_join()}</span>
            </label>
            <label htmlFor="cp-new-portal" className="flex items-center gap-2">
              <Checkbox
                id="cp-new-portal"
                checked={showInPortal}
                onCheckedChange={(v) => setShowInPortal(Boolean(v))}
              />
              <span>{m.crm_purpose_show_portal()}</span>
            </label>
          </div>
          <Button
            className="justify-self-start"
            disabled={code.length < 2 || !name.trim() || save.isPending}
            onClick={() =>
              void save.mutate({
                orgSlug,
                code,
                name,
                description: description || null,
                channel,
                showOnJoinForm,
                showInPortal,
                sortOrder: (purposes?.length ?? 0) * 10 + 10,
                active: true,
              })
            }
          >
            {m.crm_purpose_add()}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
