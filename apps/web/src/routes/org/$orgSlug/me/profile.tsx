import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { FieldGroup } from "@capp/ui/components/field";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader, showError } from "~/components/bookkeeping.tsx";
import {
  type AddressDraft,
  AddressesEditor,
  ConsentsEditor,
  type ContactDraft,
  ContactsEditor,
  LoginEmailNotice,
} from "~/components/crm.tsx";
import { requirePerson, usePersonal } from "~/components/personal.tsx";
import { client } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/me/profile")({
  beforeLoad: requirePerson,
  component: ProfilePage,
});

function ProfilePage() {
  const { orgSlug, partyId, data, refresh } = usePersonal();
  const { contacts: initialContacts, addresses: initialAddresses, consentPurposes, consents: initialConsents } = data;
  const [emails, setEmails] = useState<ContactDraft[]>(() => initialContacts.filter((c) => c.channel === "email"));
  const [phones, setPhones] = useState<ContactDraft[]>(() => initialContacts.filter((c) => c.channel === "phone"));
  const [addresses, setAddresses] = useState<AddressDraft[]>(() =>
    initialAddresses.map((a) => ({
      id: a.id,
      label: a.label,
      street: a.street,
      postalCode: a.postalCode ?? "",
      city: a.city,
      province: a.province ?? "",
      country: a.country,
      isPrimary: a.isPrimary,
    })),
  );
  const [consentValues, setConsentValues] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(initialConsents.map((c) => [c.purposeCode, c.granted])),
  );

  const save = useMutation({
    mutationFn: () =>
      client.portal.updateProfile({
        orgSlug,
        partyId,
        contacts: [...emails, ...phones].filter((c) => c.value.trim().length > 0),
        addresses: addresses.filter((a) => a.street.trim().length > 0 && a.city.trim().length > 0),
        consents: consentPurposes.map((p) => ({
          purposeCode: p.code,
          granted: Boolean(consentValues[p.code]),
        })),
      }),
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });

  return (
    <>
      <PageHeader title={m.portal_tab_profile()} />
      <FieldGroup className="grid gap-6">
        <LoginEmailNotice email={data.loginEmail} />
        <ContactsEditor channel="email" items={emails} onChange={setEmails} />
        <ContactsEditor channel="phone" items={phones} onChange={setPhones} />
        <AddressesEditor items={addresses} onChange={setAddresses} />
        <ConsentsEditor purposes={consentPurposes} values={consentValues} onChange={setConsentValues} />
        <Button className="justify-self-start" disabled={save.isPending} onClick={() => void save.mutate()}>
          {m.save_changes()}
        </Button>
      </FieldGroup>
    </>
  );
}
