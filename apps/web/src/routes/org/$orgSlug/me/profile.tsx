import { m } from "@capp/i18n/messages";
import { FieldGroup } from "@capp/ui/components/field";
import { useStore } from "@tanstack/react-form";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader, showError } from "~/components/bookkeeping.tsx";
import { AddressesEditor, ConsentsEditor, ContactsEditor, LoginEmailNotice } from "~/components/crm.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { requirePerson, usePersonal } from "~/components/personal.tsx";
import { client } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";
import { checkAddresses, contactPatch, contactValues, editsOf } from "~/lib/person-values.ts";

export const Route = createFileRoute("/org/$orgSlug/me/profile")({
  head: () => pageTitle(m.portal_tab_profile()),
  beforeLoad: requirePerson,
  component: ProfilePage,
});

function ProfilePage() {
  const { orgSlug, partyId, data, load } = usePersonal();
  // What the server had when the form was opened, or last saved: what differs from it is what changed.
  const [saved, setSaved] = useState(() => contactValues(data));
  const form = useAppForm({
    defaultValues: saved,
    onSubmit: async ({ value }) => {
      try {
        const now = contactValues(await load());
        const edits = editsOf(contactPatch(saved), contactPatch(value), contactPatch(now));
        await client.portal.updateProfile({ orgSlug, partyId, ...edits });
        // From here on the form shows what is stored: also what others changed, and the ids of new rows.
        const stored = contactValues(await load());
        setSaved(stored);
        form.reset(stored);
        toast.success(m.dir_saved());
      } catch (error) {
        showError(error);
      }
    },
  });
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  // Saving ends with the form showing what is stored, so what is typed meanwhile would be lost.
  const saving = useStore(form.store, (state) => state.isSubmitting);

  return (
    <>
      <PageHeader title={m.portal_tab_profile()} />
      <form onSubmit={submit(form)} noValidate inert={saving}>
        <FieldGroup className="grid gap-6">
          <LoginEmailNotice email={data.loginEmail} />
          <form.AppField name="emails">
            {(field) => <ContactsEditor channel="email" items={field.state.value} onChange={field.handleChange} />}
          </form.AppField>
          <form.AppField name="phones">
            {(field) => <ContactsEditor channel="phone" items={field.state.value} onChange={field.handleChange} />}
          </form.AppField>
          <form.AppField name="addresses" validators={{ onChange: checkAddresses }}>
            {(field) => (
              <AddressesEditor items={field.state.value} onChange={field.handleChange} attempted={attempted} />
            )}
          </form.AppField>
          <form.AppField name="consents">
            {(field) => (
              <ConsentsEditor
                purposes={data.consentPurposes}
                values={field.state.value}
                onChange={field.handleChange}
              />
            )}
          </form.AppField>
          <form.AppForm>
            <form.SubmitButton className="justify-self-start">{m.save_changes()}</form.SubmitButton>
          </form.AppForm>
        </FieldGroup>
      </form>
    </>
  );
}
