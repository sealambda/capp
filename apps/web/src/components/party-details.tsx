import { PARTY_TAGS } from "@capp/api/schemas";
import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import {
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  Field as FieldRow,
  FieldSet,
} from "@capp/ui/components/field";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { useStore } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Archive, ArchiveRestore } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Chips, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { ConfirmByName } from "~/components/confirm-by-name.tsx";
import { AddressesEditor, ConsentsEditor, ContactsEditor, LoginEmailNotice } from "~/components/crm.tsx";
import { tagLabel, toPartyCode } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { type Profile, queries } from "~/components/party-section.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import { checkAddresses, contactPatch, contactValues, editsOf } from "~/lib/person-values.ts";

type Tag = (typeof PARTY_TAGS)[number];

const valuesOf = (profile: Profile) => ({
  kind: profile.kind,
  displayName: profile.displayName,
  firstName: profile.firstName ?? "",
  lastName: profile.lastName ?? "",
  birthDate: profile.birthDate ?? "",
  birthPlace: profile.birthPlace ?? "",
  birthProvince: profile.birthProvince ?? "",
  tags: profile.tags,
  code: profile.code ?? "",
  crmTags: profile.crmTags.join(", "),
  notes: profile.notes ?? "",
  memberRecord: {
    guardianName: profile.memberRecord?.guardianName ?? "",
    initiative: profile.memberRecord?.initiative ?? "",
    privacyNoticeVersion: profile.memberRecord?.privacyNoticeVersion ?? "",
  },
  ...contactValues(profile),
});

/** The form as the API takes it. */
const patchOf = (values: ReturnType<typeof valuesOf>) => ({
  kind: values.kind,
  ...(values.kind === "person"
    ? {
        firstName: values.firstName || null,
        lastName: values.lastName || null,
        birthDate: values.birthDate || null,
        birthPlace: values.birthPlace || null,
        birthProvince: values.birthProvince || null,
      }
    : { displayName: values.displayName }),
  tags: values.tags as Tag[],
  ...(values.tags.includes("federation") ? { code: values.code } : {}),
  crmTags: values.crmTags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean),
  notes: values.notes,
  memberRecord: values.memberRecord,
  ...contactPatch(values),
});

export function DetailsTab({ orgSlug, profile, officer }: { orgSlug: string; profile: Profile; officer: boolean }) {
  const refresh = useRefreshBooks();
  const rolesId = useId();
  const queryClient = useQueryClient();
  const load = async () =>
    valuesOf(await queryClient.fetchQuery({ ...queries(orgSlug, profile.id).profile, staleTime: 0 }));
  // What the server had when the form was opened, or last saved: what differs from it is what changed.
  const [saved, setSaved] = useState(() => valuesOf(profile));
  const form = useAppForm({
    defaultValues: saved,
    onSubmit: async ({ value }) => {
      try {
        const edits = editsOf(patchOf(saved), patchOf(value), patchOf(await load()));
        await client.directory.updateParty({ orgSlug, id: profile.id, ...edits });
        await refresh();
        // From here on the form shows what is stored: also what others changed, and the ids of new rows.
        const stored = await load();
        setSaved(stored);
        form.reset(stored);
        toast.success(m.dir_saved());
      } catch (error) {
        showError(error);
      }
    },
  });
  const person = useStore(form.store, (state) => state.values.kind === "person");
  const federation = useStore(form.store, (state) => state.values.tags.includes("federation"));
  const attempted = useStore(form.store, (state) => state.submissionAttempts > 0);
  // Saving ends with the form showing what is stored, so what is typed meanwhile would be lost.
  const saving = useStore(form.store, (state) => state.isSubmitting);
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

  const text = (
    name: "displayName" | "firstName" | "lastName" | "birthDate" | "birthPlace" | "birthProvince",
    label: string,
    type = "text",
  ) => (
    <form.AppField name={name}>
      {(field) => <field.TextField label={label} type={type} disabled={!officer} />}
    </form.AppField>
  );

  return (
    <div className="grid gap-6">
      <form className="grid gap-6" onSubmit={submit(form)} noValidate inert={saving}>
        <FieldGroup>
          <form.AppField name="kind">
            {(field) => (
              <Chips
                label={m.dir_kind()}
                value={field.state.value}
                disabled={!officer}
                options={[
                  { value: "person", label: m.dir_kind_person() },
                  { value: "organization", label: m.dir_kind_organization() },
                ]}
                onChange={(next) => field.handleChange(next === "organization" ? "organization" : "person")}
              />
            )}
          </form.AppField>

          {person ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                {text("firstName", m.crm_first_name())}
                {text("lastName", m.crm_last_name())}
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                {text("birthDate", m.crm_birth_date(), "date")}
                {text("birthPlace", m.crm_birth_place())}
                {text("birthProvince", m.crm_birth_province())}
              </div>
            </>
          ) : (
            text("displayName", m.dir_company_name())
          )}

          <form.AppField name="tags">
            {(field) => (
              <FieldRow>
                <FieldLabel id={rolesId}>{m.dir_roles()}</FieldLabel>
                <ToggleGroup
                  multiple
                  aria-labelledby={rolesId}
                  variant="outline"
                  className="w-full flex-wrap"
                  disabled={!officer}
                  value={field.state.value}
                  onValueChange={field.handleChange}
                >
                  {/* Being a member is not chosen here: approving a request or selling a card says so. */}
                  {PARTY_TAGS.filter((tag) => tag !== "member").map((tag) => (
                    <ToggleGroupItem key={tag} value={tag}>
                      {tagLabel(tag)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </FieldRow>
            )}
          </form.AppField>

          {federation && (
            <form.AppField name="code" validators={{ onChange: z.string().min(1) }}>
              {(field) => (
                <field.TextField
                  label={m.dir_code()}
                  description={m.dir_federation_code_hint()}
                  transform={toPartyCode}
                  maxLength={32}
                  disabled={!officer || Boolean(profile.code)}
                />
              )}
            </form.AppField>
          )}

          <form.AppField name="crmTags">
            {(field) => (
              <field.TextField label={m.crm_tags_label()} placeholder={m.crm_tags_placeholder()} disabled={!officer} />
            )}
          </form.AppField>
          <form.AppField name="notes">
            {(field) => <field.TextField label={m.dir_notes()} rows={3} disabled={!officer} />}
          </form.AppField>
        </FieldGroup>

        <LoginEmailNotice email={profile.loginEmail} />
        <form.AppField name="emails">
          {(field) => (
            <ContactsEditor
              channel="email"
              items={field.state.value}
              onChange={field.handleChange}
              disabled={!officer}
            />
          )}
        </form.AppField>
        <form.AppField name="phones">
          {(field) => (
            <ContactsEditor
              channel="phone"
              items={field.state.value}
              onChange={field.handleChange}
              disabled={!officer}
            />
          )}
        </form.AppField>
        <form.AppField name="addresses" validators={{ onChange: checkAddresses }}>
          {(field) => (
            <AddressesEditor
              items={field.state.value}
              onChange={field.handleChange}
              attempted={attempted}
              disabled={!officer}
            />
          )}
        </form.AppField>
        <form.AppField name="consents">
          {(field) => (
            <ConsentsEditor
              purposes={profile.consentPurposes}
              values={field.state.value}
              meta={consentMeta}
              onChange={field.handleChange}
              disabled={!officer}
            />
          )}
        </form.AppField>

        {person && (
          <FieldSet>
            <FieldLegend variant="label">{m.crm_member_record_title()}</FieldLegend>
            {profile.memberRecord?.statuteAcceptedAt && (
              <FieldDescription>
                {m.crm_statute_accepted()}:{" "}
                {formatDay(new Date(profile.memberRecord.statuteAcceptedAt).toISOString().slice(0, 10))}
              </FieldDescription>
            )}
            <div className="grid gap-4 sm:grid-cols-3">
              <form.AppField name="memberRecord.guardianName">
                {(field) => <field.TextField label={m.crm_guardian_name()} disabled={!officer} />}
              </form.AppField>
              <form.AppField name="memberRecord.initiative">
                {(field) => <field.TextField label={m.crm_initiative()} disabled={!officer} />}
              </form.AppField>
              <form.AppField name="memberRecord.privacyNoticeVersion">
                {(field) => <field.TextField label={m.crm_privacy_version()} disabled={!officer} />}
              </form.AppField>
            </div>
          </FieldSet>
        )}

        {officer && (
          <div className="flex flex-wrap items-center gap-3">
            <form.AppForm>
              <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
            </form.AppForm>
            <Button type="button" variant="ghost" onClick={() => void toggleArchive()}>
              {profile.active ? <Archive aria-hidden /> : <ArchiveRestore aria-hidden />}
              {profile.active ? m.dir_archive() : m.dir_unarchive()}
            </Button>
          </div>
        )}
      </form>
      {officer && profile.kind === "person" && <ErasePerson orgSlug={orgSlug} profile={profile} />}
    </div>
  );
}

/** For someone who asks to be forgotten: what only the club's memory needs goes, what the books need stays. */
function ErasePerson({ orgSlug, profile }: { orgSlug: string; profile: Profile }) {
  const refresh = useRefreshBooks();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { displayName: name } = profile;
  // Mirrors the server: whoever still signs in for them would fill it all in again.
  if (profile.access.status !== "none" || profile.grants.length > 0) {
    return <FieldDescription>{m.dir_erase_access_first()}</FieldDescription>;
  }
  const erase = async () => {
    try {
      await client.memberships.erasePerson({ orgSlug, partyId: profile.id });
      await navigate({ to: "/org/$orgSlug/directory", params: { orgSlug } });
      // Their certificates and join requests are gone from the membership lists too.
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: orpc.memberships.key() })]);
      toast.success(m.dir_erased({ name }));
    } catch (error) {
      showError(error);
    }
  };
  return (
    <div>
      <ConfirmByName
        name={name}
        action={m.dir_erase()}
        title={m.dir_erase_title({ name })}
        warning={m.dir_erase_warning()}
        onConfirm={erase}
      />
    </div>
  );
}
