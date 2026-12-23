import { identitySettingsInput } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { FieldGroup } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Copy, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { showError } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";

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
  privacyNoticeVersion: z.string().trim().max(40),
});

export function IdentityCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.getIdentitySettings.queryOptions({ input: { orgSlug } });
  const { data } = useQuery(options);
  const save = useMutation({
    mutationFn: (values: z.infer<typeof identitySettingsInput>) =>
      client.memberships.updateIdentitySettings({ orgSlug, ...values }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });

  if (!data) return null;
  return <IdentityForm initial={data} onSave={(values) => save.mutateAsync(values)} />;
}

function IdentityForm({
  initial,
  onSave,
}: {
  initial: z.infer<typeof identitySettingsInput>;
  onSave: (values: z.infer<typeof identitySettingsInput>) => Promise<unknown>;
}) {
  const form = useAppForm({
    defaultValues: initial,
    validators: { onChange: identitySettingsInput },
    onSubmit: async ({ value }) => {
      await onSave(identitySettingsInput.parse(value));
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_identity_title()}</h2>
        </CardTitle>
        <CardDescription>{m.settings_identity_description()}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit(form)} noValidate className="sm:max-w-md">
          <FieldGroup>
            <form.AppField name="legalName">
              {(field) => <field.TextField label={m.settings_identity_legal_name()} autoComplete="organization" />}
            </form.AppField>
            <form.AppField name="legalAddress">
              {(field) => <field.TextField label={m.settings_identity_address()} />}
            </form.AppField>
            <form.AppField name="taxCode">
              {(field) => <field.TextField label={m.settings_identity_tax_code()} />}
            </form.AppField>
            <form.AppField name="vatNumber">
              {(field) => <field.TextField label={m.settings_identity_vat()} />}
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

export function BankTransferCard({ orgSlug }: { orgSlug: string }) {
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

export function LegalDocsCard({ orgSlug }: { orgSlug: string }) {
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
        privacyNoticeVersion: data.privacyNoticeVersion ?? "",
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
            <form.AppField name="privacyNoticeVersion">
              {(field) => <field.TextField label={m.settings_privacy_version()} placeholder="2026-01" />}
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

export function PublicJoinLinkCard({ orgSlug }: { orgSlug: string }) {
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
