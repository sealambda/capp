import { clubSettingsInput } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";
import { showError } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import { changes } from "~/lib/person-values.ts";

type ClubSettings = z.infer<typeof clubSettingsInput>;

/** What the club says of itself: who it legally is, where members pay, its documents. */
export function ClubCard({ orgSlug }: { orgSlug: string }) {
  // Not cached: the form starts from what it is given and does not follow it, so it has to be fresh.
  const { data } = useQuery({ ...orpc.memberships.getClubSettings.queryOptions({ input: { orgSlug } }), gcTime: 0 });
  return data ? <ClubForm orgSlug={orgSlug} stored={data} /> : null;
}

function ClubForm({ orgSlug, stored }: { orgSlug: string; stored: ClubSettings }) {
  // What the server had when the form was opened, or last saved: what differs from it is what changed.
  const [saved, setSaved] = useState(stored);
  const form = useAppForm({
    defaultValues: saved,
    validators: { onChange: clubSettingsInput },
    onSubmit: async ({ value }) => {
      try {
        // Only what was changed here: another officer may have saved the rest meanwhile.
        const next = clubSettingsInput.parse(value);
        await client.memberships.updateClubSettings({ orgSlug, ...changes(saved, next) });
        setSaved(next);
        toast.success(m.dir_saved());
      } catch (error) {
        showError(error);
      }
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
            <FieldSet>
              <FieldLegend>{m.settings_bank_title()}</FieldLegend>
              <FieldDescription>{m.settings_bank_description()}</FieldDescription>
              <form.AppField name="bankTransfer.iban">
                {(field) => <field.TextField label={m.portal_iban()} placeholder="IT60X0542811101000000123456" />}
              </form.AppField>
              <form.AppField name="bankTransfer.accountHolder">
                {(field) => <field.TextField label={m.settings_bank_holder()} />}
              </form.AppField>
              <form.AppField name="bankTransfer.bankName">
                {(field) => <field.TextField label={m.settings_bank_name()} />}
              </form.AppField>
            </FieldSet>
            <FieldSet>
              <FieldLegend>{m.settings_legal_docs_title()}</FieldLegend>
              <FieldDescription>{m.settings_legal_docs_description()}</FieldDescription>
              <form.AppField name="legalDocs.statuteUrl">
                {(field) => (
                  <field.TextField
                    label={m.settings_statute_url()}
                    type="url"
                    placeholder="https://example.org/statuto"
                  />
                )}
              </form.AppField>
              <form.AppField name="legalDocs.privacyPolicyUrl">
                {(field) => (
                  <field.TextField
                    label={m.settings_privacy_url()}
                    type="url"
                    placeholder="https://example.org/privacy"
                  />
                )}
              </form.AppField>
              <form.AppField name="legalDocs.privacyNoticeVersion">
                {(field) => <field.TextField label={m.settings_privacy_version()} placeholder="2026-01" />}
              </form.AppField>
            </FieldSet>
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
