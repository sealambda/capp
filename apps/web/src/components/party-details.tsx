import { PARTY_TAGS } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { FieldDescription, FieldGroup, FieldLabel, Field as FieldRow } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Textarea } from "@capp/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { useMutation } from "@tanstack/react-query";
import { Archive, ArchiveRestore } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Chips, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import {
  type AddressDraft,
  AddressesEditor,
  ConsentsEditor,
  type ContactDraft,
  ContactsEditor,
  type IdentifierDraft,
  IdentifiersEditor,
  LoginEmailNotice,
} from "~/components/crm.tsx";
import { tagLabel, toPartyCode } from "~/components/directory.tsx";
import type { Profile } from "~/components/party-section.tsx";
import { client } from "~/lib/orpc.ts";

export function DetailsTab({ orgSlug, profile, officer }: { orgSlug: string; profile: Profile; officer: boolean }) {
  const refresh = useRefreshBooks();
  const rolesId = useId();
  const [kind, setKind] = useState<"person" | "organization">(profile.kind);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [firstName, setFirstName] = useState(profile.firstName ?? "");
  const [lastName, setLastName] = useState(profile.lastName ?? "");
  const [birthDate, setBirthDate] = useState(profile.birthDate ?? "");
  const [birthPlace, setBirthPlace] = useState(profile.birthPlace ?? "");
  const [birthProvince, setBirthProvince] = useState(profile.birthProvince ?? "");
  const [tags, setTags] = useState<string[]>(() => profile.tags.filter((tag) => tag !== "member"));
  const [code, setCode] = useState(profile.code ?? "");
  const [crmTagsText, setCrmTagsText] = useState(profile.crmTags.join(", "));
  const [notes, setNotes] = useState(profile.notes ?? "");
  const [emails, setEmails] = useState<ContactDraft[]>(() => profile.contacts.filter((c) => c.channel === "email"));
  const [phones, setPhones] = useState<ContactDraft[]>(() => profile.contacts.filter((c) => c.channel === "phone"));
  const [addresses, setAddresses] = useState<AddressDraft[]>(() =>
    profile.addresses.map((a) => ({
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
  const [identifiers, setIdentifiers] = useState<IdentifierDraft[]>(() =>
    profile.identifiers.map((i) => ({
      id: i.id,
      kind: i.kind,
      value: i.value,
      issuer: i.issuer ?? "",
      issuedOn: i.issuedOn ?? "",
      expiresOn: i.expiresOn ?? "",
      isPrimary: i.isPrimary,
    })),
  );
  const [consentValues, setConsentValues] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(profile.consents.map((c) => [c.purposeCode, c.granted])),
  );
  const consentMeta = Object.fromEntries(profile.consents.map((c) => [c.purposeCode, c]));

  const toggleArchive = async () => {
    try {
      await client.directory.updateParty({ orgSlug, id: profile.id, active: !profile.active });
      await refresh();
      toast.success(m.dir_saved());
    } catch (error) {
      showError(error);
    }
  };

  const saveAll = useMutation({
    mutationFn: () => {
      const nextTags = profile.tags.includes("member") ? [...tags, "member"] : tags;
      return client.directory.updateParty({
        orgSlug,
        id: profile.id,
        kind,
        ...(kind === "person"
          ? {
              firstName: firstName || null,
              lastName: lastName || null,
              birthDate: birthDate || null,
              birthPlace: birthPlace || null,
              birthProvince: birthProvince || null,
            }
          : { displayName }),
        tags: nextTags as (typeof PARTY_TAGS)[number][],
        ...(tags.includes("federation") && !profile.code ? { code } : {}),
        crmTags: crmTagsText
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        notes,
        contacts: [...emails, ...phones].filter((c) => c.value.trim().length > 0),
        addresses: addresses.filter((a) => a.street.trim().length > 0 && a.city.trim().length > 0),
        identifiers: identifiers
          .filter((i) => i.value.trim().length > 0)
          .map((i) => ({
            ...i,
            issuer: i.issuer || null,
            issuedOn: i.issuedOn || null,
            expiresOn: i.expiresOn || null,
          })),
        consents: profile.consentPurposes.map((p) => ({
          purposeCode: p.code,
          granted: Boolean(consentValues[p.code]),
        })),
      });
    },
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });

  return (
    <form
      className="grid gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (officer) void saveAll.mutate();
      }}
    >
      <FieldGroup>
        <Chips
          label={m.dir_kind()}
          value={kind}
          disabled={!officer}
          options={[
            { value: "person", label: m.dir_kind_person() },
            { value: "organization", label: m.dir_kind_organization() },
          ]}
          onChange={(next) => setKind(next === "organization" ? "organization" : "person")}
        />

        {kind === "person" ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldRow>
                <FieldLabel htmlFor="p-first-name">{m.crm_first_name()}</FieldLabel>
                <Input
                  id="p-first-name"
                  disabled={!officer}
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              </FieldRow>
              <FieldRow>
                <FieldLabel htmlFor="p-last-name">{m.crm_last_name()}</FieldLabel>
                <Input
                  id="p-last-name"
                  disabled={!officer}
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                />
              </FieldRow>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <FieldRow>
                <FieldLabel htmlFor="p-birth-date">{m.crm_birth_date()}</FieldLabel>
                <Input
                  id="p-birth-date"
                  type="date"
                  disabled={!officer}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
              </FieldRow>
              <FieldRow>
                <FieldLabel htmlFor="p-birth-place">{m.crm_birth_place()}</FieldLabel>
                <Input
                  id="p-birth-place"
                  disabled={!officer}
                  value={birthPlace}
                  onChange={(e) => setBirthPlace(e.target.value)}
                />
              </FieldRow>
              <FieldRow>
                <FieldLabel htmlFor="p-birth-province">{m.crm_birth_province()}</FieldLabel>
                <Input
                  id="p-birth-province"
                  disabled={!officer}
                  value={birthProvince}
                  onChange={(e) => setBirthProvince(e.target.value)}
                />
              </FieldRow>
            </div>
          </>
        ) : (
          <FieldRow>
            <FieldLabel htmlFor="p-company-name">{m.dir_company_name()}</FieldLabel>
            <Input
              id="p-company-name"
              disabled={!officer}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </FieldRow>
        )}

        <FieldRow>
          <FieldLabel id={rolesId}>{m.dir_roles()}</FieldLabel>
          <ToggleGroup
            multiple
            aria-labelledby={rolesId}
            variant="outline"
            className="w-full flex-wrap"
            disabled={!officer}
            value={tags}
            onValueChange={setTags}
          >
            {PARTY_TAGS.filter((tag) => tag !== "member").map((tag) => (
              <ToggleGroupItem key={tag} value={tag}>
                {tagLabel(tag)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldRow>

        {tags.includes("federation") && (
          <FieldRow>
            <FieldLabel htmlFor="p-code">{m.dir_code()}</FieldLabel>
            <Input
              id="p-code"
              required
              maxLength={32}
              disabled={!officer || Boolean(profile.code)}
              aria-describedby="p-code-hint"
              value={code}
              onChange={(e) => setCode(toPartyCode(e.target.value))}
            />
            <FieldDescription id="p-code-hint">{m.dir_federation_code_hint()}</FieldDescription>
          </FieldRow>
        )}

        <FieldRow>
          <FieldLabel htmlFor="p-crm-tags">{m.crm_tags_label()}</FieldLabel>
          <Input
            id="p-crm-tags"
            disabled={!officer}
            placeholder={m.crm_tags_placeholder()}
            value={crmTagsText}
            onChange={(e) => setCrmTagsText(e.target.value)}
          />
        </FieldRow>

        <FieldRow>
          <FieldLabel htmlFor="p-notes">{m.dir_notes()}</FieldLabel>
          <Textarea
            id="p-notes"
            rows={3}
            disabled={!officer}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </FieldRow>
      </FieldGroup>

      <IdentifiersEditor items={identifiers} onChange={setIdentifiers} disabled={!officer} />
      <LoginEmailNotice email={profile.loginEmail} />
      <ContactsEditor channel="email" items={emails} onChange={setEmails} disabled={!officer} />
      <ContactsEditor channel="phone" items={phones} onChange={setPhones} disabled={!officer} />
      <AddressesEditor items={addresses} onChange={setAddresses} disabled={!officer} />
      <ConsentsEditor
        purposes={profile.consentPurposes}
        values={consentValues}
        meta={consentMeta}
        onChange={setConsentValues}
        disabled={!officer}
      />

      {officer && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={saveAll.isPending}>
            {m.dir_save()}
          </Button>
          <Button type="button" variant="ghost" onClick={() => void toggleArchive()}>
            {profile.active ? <Archive aria-hidden /> : <ArchiveRestore aria-hidden />}
            {profile.active ? m.dir_archive() : m.dir_unarchive()}
          </Button>
        </div>
      )}
    </form>
  );
}
