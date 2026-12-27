import { ADDRESS_LABELS, CONTACT_LABELS, IDENTIFIER_KINDS } from "@capp/api/schemas";
import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Button } from "@capp/ui/components/button";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldError, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Plus, Trash2 } from "lucide-react";
import { missingIn } from "~/lib/person-values.ts";

export type ContactDraft = {
  id?: string | undefined;
  channel: "email" | "phone";
  value: string;
  label: string;
  isPreferred: boolean;
};

export type AddressDraft = {
  id?: string | undefined;
  label: string;
  street: string;
  postalCode: string;
  city: string;
  province: string;
  country: string;
  isPrimary: boolean;
};

export type IdentifierDraft = {
  id?: string | undefined;
  kind: string;
  value: string;
  issuer: string;
  issuedOn: string;
  expiresOn: string;
  isPrimary: boolean;
};

export type ConsentPurposeView = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  channel: "email" | "phone" | "media" | "other";
  showOnJoinForm: boolean;
  showInPortal: boolean;
  sortOrder: number;
  active: boolean;
};

export type ConsentStateView = {
  purposeCode: string;
  granted: boolean;
  source?: string | undefined;
  updatedAt?: number | undefined;
};

const CONTACT_LABEL_TEXT: Record<string, () => string> = {
  personal: m.crm_label_personal,
  work: m.crm_label_work,
  mobile: m.crm_label_mobile,
  home: m.crm_label_home,
  emergency: m.crm_label_emergency,
  billing: m.crm_label_billing,
  other: m.crm_label_other,
};

const ADDRESS_LABEL_TEXT: Record<string, () => string> = {
  residence: m.crm_label_residence,
  domicile: m.crm_label_domicile,
  billing: m.crm_label_billing,
  other: m.crm_label_other,
};

const ID_KIND_TEXT: Record<string, () => string> = {
  codice_fiscale: m.crm_id_codice_fiscale,
  vat_number: m.crm_id_vat_number,
  id_card: m.crm_id_id_card,
  passport: m.crm_id_passport,
  nautical_licence: m.crm_id_nautical_licence,
  gmdss: m.crm_id_gmdss,
  licence: m.crm_id_licence,
  other: m.crm_id_other,
};

const CONSENT_SOURCE_TEXT: Record<string, () => string> = {
  join_form: m.crm_source_join_form,
  portal: m.crm_source_portal,
  staff: m.crm_source_staff,
  import: m.crm_source_import,
};

const crmLabelText = (label: string) => CONTACT_LABEL_TEXT[label]?.() ?? ADDRESS_LABEL_TEXT[label]?.() ?? label;

export const identifierKindLabel = (kind: string) => ID_KIND_TEXT[kind]?.() ?? kind;

export function LoginEmailNotice({ email }: { email: string | null }) {
  if (!email) return null;
  return (
    <Alert>
      <AlertTitle>{m.crm_login_email_label()}</AlertTitle>
      <AlertDescription className="grid gap-1 text-sm">
        <code className="font-mono">{email}</code>
        <span className="text-muted-foreground text-xs">{m.crm_login_email_hint()}</span>
      </AlertDescription>
    </Alert>
  );
}

export function ContactsEditor({
  channel,
  items,
  onChange,
  disabled,
}: {
  channel: "email" | "phone";
  items: ContactDraft[];
  onChange: (next: ContactDraft[]) => void;
  disabled?: boolean;
}) {
  const title = channel === "email" ? m.crm_emails_title() : m.crm_phones_title();
  const addLabel = channel === "email" ? m.crm_add_email() : m.crm_add_phone();
  const update = (index: number, patch: Partial<ContactDraft>) => {
    const next = items.map((item, idx) => {
      if (patch.isPreferred === true && item.channel === channel) {
        return idx === index ? { ...item, ...patch, isPreferred: true } : { ...item, isPreferred: false };
      }
      return idx === index ? { ...item, ...patch } : item;
    });
    onChange(next);
  };
  const add = () =>
    onChange([
      ...items,
      {
        channel,
        value: "",
        label: channel === "email" ? "personal" : "mobile",
        isPreferred: items.length === 0,
      },
    ]);
  const remove = (index: number) => {
    const next = items.filter((_, idx) => idx !== index);
    if (next.length > 0 && !next.some((c) => c.isPreferred) && next[0]) {
      next[0] = { ...next[0], isPreferred: true };
    }
    onChange(next);
  };

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-sm">{title}</span>
        {!disabled && (
          <Button type="button" variant="outline" size="sm" onClick={add}>
            <Plus aria-hidden /> {addLabel}
          </Button>
        )}
      </div>
      {items.length === 0 && <p className="text-muted-foreground text-sm">{m.dir_none()}</p>}
      {items.map((item, idx) => (
        <div
          key={item.id ?? `${channel}-${idx}`}
          className="grid grid-cols-[1fr_auto] items-center gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_9rem_auto_auto]"
        >
          <Input
            type={channel === "email" ? "email" : "tel"}
            aria-label={`${title} ${idx + 1}`}
            className="col-span-2 sm:col-span-1"
            placeholder={channel === "email" ? "name@example.com" : "+39 333 1234567"}
            disabled={disabled}
            value={item.value}
            onChange={(e) => update(idx, { value: e.target.value })}
          />
          <NativeSelect
            aria-label={m.crm_label()}
            className="col-span-2 sm:col-span-1"
            disabled={disabled}
            value={item.label}
            onChange={(e) => update(idx, { label: e.target.value })}
          >
            {CONTACT_LABELS.map((label) => (
              <NativeSelectOption key={label} value={label}>
                {crmLabelText(label)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <label htmlFor={`${channel}-pref-${idx}`} className="flex items-center gap-2 whitespace-nowrap text-sm">
            <Checkbox
              id={`${channel}-pref-${idx}`}
              checked={item.isPreferred}
              disabled={disabled}
              onCheckedChange={() => update(idx, { isPreferred: true })}
            />
            <span>{m.crm_preferred()}</span>
          </label>
          {!disabled && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={m.bk_remove_row()}
              onClick={() => remove(idx)}
            >
              <Trash2 aria-hidden />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export function AddressesEditor({
  items,
  onChange,
  attempted,
  disabled,
}: {
  items: AddressDraft[];
  onChange: (next: AddressDraft[]) => void;
  /** Saving was tried: from then on an address without its street or city says so. */
  attempted: boolean;
  disabled?: boolean;
}) {
  const required = (missing: boolean) =>
    attempted && missing
      ? { field: { "data-invalid": true }, input: { "aria-invalid": true }, error: m.validation_required() }
      : { field: {}, input: {}, error: null };
  const update = (index: number, patch: Partial<AddressDraft>) => {
    const next = items.map((item, idx) => {
      if (patch.isPrimary === true) {
        return idx === index ? { ...item, ...patch, isPrimary: true } : { ...item, isPrimary: false };
      }
      return idx === index ? { ...item, ...patch } : item;
    });
    onChange(next);
  };
  const add = () =>
    onChange([
      ...items,
      {
        label: items.length === 0 ? "residence" : "domicile",
        street: "",
        postalCode: "",
        city: "",
        province: "",
        country: "IT",
        isPrimary: items.length === 0,
      },
    ]);
  const remove = (index: number) => {
    const next = items.filter((_, idx) => idx !== index);
    if (next.length > 0 && !next.some((a) => a.isPrimary) && next[0]) {
      next[0] = { ...next[0], isPrimary: true };
    }
    onChange(next);
  };

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-sm">{m.crm_addresses_title()}</span>
        {!disabled && (
          <Button type="button" variant="outline" size="sm" onClick={add}>
            <Plus aria-hidden /> {m.crm_add_address()}
          </Button>
        )}
      </div>
      {items.length === 0 && <p className="text-muted-foreground text-sm">{m.dir_none()}</p>}
      {items.map((item, idx) => {
        const missing = missingIn(item);
        const [street, city] = [required(missing.street), required(missing.city)];
        return (
          <div key={item.id ?? `addr-${idx}`} className="grid gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <NativeSelect
                  aria-label={m.crm_label()}
                  disabled={disabled}
                  value={item.label}
                  onChange={(e) => update(idx, { label: e.target.value })}
                >
                  {ADDRESS_LABELS.map((label) => (
                    <NativeSelectOption key={label} value={label}>
                      {crmLabelText(label)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <label htmlFor={`addr-primary-${idx}`} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id={`addr-primary-${idx}`}
                    checked={item.isPrimary}
                    disabled={disabled}
                    onCheckedChange={() => update(idx, { isPrimary: true })}
                  />
                  <span>{m.crm_primary()}</span>
                </label>
              </div>
              {!disabled && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={m.bk_remove_row()}
                  onClick={() => remove(idx)}
                >
                  <Trash2 aria-hidden />
                </Button>
              )}
            </div>
            <Field {...street.field}>
              <FieldLabel htmlFor={`addr-street-${idx}`}>{m.crm_street()}</FieldLabel>
              <Input
                id={`addr-street-${idx}`}
                {...street.input}
                disabled={disabled}
                value={item.street}
                onChange={(e) => update(idx, { street: e.target.value })}
              />
              <FieldError>{street.error}</FieldError>
            </Field>
            <div className="grid gap-2 sm:grid-cols-4">
              <Field>
                <FieldLabel htmlFor={`addr-postal-${idx}`}>{m.crm_postal_code()}</FieldLabel>
                <Input
                  id={`addr-postal-${idx}`}
                  disabled={disabled}
                  value={item.postalCode}
                  onChange={(e) => update(idx, { postalCode: e.target.value })}
                />
              </Field>
              <Field {...city.field}>
                <FieldLabel htmlFor={`addr-city-${idx}`}>{m.crm_city()}</FieldLabel>
                <Input
                  id={`addr-city-${idx}`}
                  {...city.input}
                  disabled={disabled}
                  value={item.city}
                  onChange={(e) => update(idx, { city: e.target.value })}
                />
                <FieldError>{city.error}</FieldError>
              </Field>
              <Field>
                <FieldLabel htmlFor={`addr-province-${idx}`}>{m.crm_province()}</FieldLabel>
                <Input
                  id={`addr-province-${idx}`}
                  disabled={disabled}
                  value={item.province}
                  onChange={(e) => update(idx, { province: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`addr-country-${idx}`}>{m.crm_country()}</FieldLabel>
                <Input
                  id={`addr-country-${idx}`}
                  disabled={disabled}
                  value={item.country}
                  onChange={(e) => update(idx, { country: e.target.value })}
                />
              </Field>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function IdentifiersEditor({
  items,
  onChange,
}: {
  items: IdentifierDraft[];
  onChange: (next: IdentifierDraft[]) => void;
}) {
  const update = (index: number, patch: Partial<IdentifierDraft>) =>
    onChange(items.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  const add = () =>
    onChange([
      ...items,
      {
        kind: items.some((i) => i.kind === "codice_fiscale") ? "id_card" : "codice_fiscale",
        value: "",
        issuer: "",
        issuedOn: "",
        expiresOn: "",
        isPrimary: true,
      },
    ]);
  const remove = (index: number) => onChange(items.filter((_, idx) => idx !== index));

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2 max-sm:flex-col max-sm:items-start">
        <p className="text-muted-foreground text-sm">{m.doc_edit_hint()}</p>
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus aria-hidden /> {m.crm_add_identifier()}
        </Button>
      </div>
      {items.length === 0 && <p className="text-muted-foreground text-sm">{m.dir_none()}</p>}
      {items.map((item, idx) => (
        <div key={item.id ?? `id-${idx}`} className="grid gap-2 rounded-lg border p-3">
          <div className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[11rem_1fr_auto]">
            <NativeSelect
              aria-label={m.crm_id_kind()}
              value={item.kind}
              onChange={(e) => update(idx, { kind: e.target.value })}
            >
              {IDENTIFIER_KINDS.map((kind) => (
                <NativeSelectOption key={kind} value={kind}>
                  {identifierKindLabel(kind)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Input
              aria-label={m.crm_id_value()}
              placeholder={m.crm_id_value()}
              className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto"
              value={item.value}
              onChange={(e) => update(idx, { value: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={m.bk_remove_row()}
              onClick={() => remove(idx)}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor={`id-issuer-${idx}`}>{m.crm_id_issuer()}</FieldLabel>
              <Input
                id={`id-issuer-${idx}`}
                value={item.issuer}
                onChange={(e) => update(idx, { issuer: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`id-issued-${idx}`}>{m.crm_id_issued_on()}</FieldLabel>
              <Input
                id={`id-issued-${idx}`}
                type="date"
                value={item.issuedOn}
                onChange={(e) => update(idx, { issuedOn: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`id-expires-${idx}`}>{m.crm_id_expires_on()}</FieldLabel>
              <Input
                id={`id-expires-${idx}`}
                type="date"
                value={item.expiresOn}
                onChange={(e) => update(idx, { expiresOn: e.target.value })}
              />
            </Field>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ConsentsEditor({
  purposes,
  values,
  meta,
  onChange,
  disabled,
}: {
  purposes: ConsentPurposeView[];
  values: Record<string, boolean>;
  meta?: Record<string, ConsentStateView>;
  onChange: (next: Record<string, boolean>) => void;
  disabled?: boolean;
}) {
  if (purposes.length === 0) return null;
  return (
    <div className="grid gap-2">
      <span className="font-medium text-sm">{m.crm_consents_title()}</span>
      {purposes.map((purpose) => {
        const info = meta?.[purpose.code];
        return (
          <label
            key={purpose.code}
            htmlFor={`consent-${purpose.code}`}
            className="flex items-start gap-2 rounded-lg border p-3 text-sm"
          >
            <Checkbox
              id={`consent-${purpose.code}`}
              checked={Boolean(values[purpose.code])}
              disabled={disabled}
              onCheckedChange={(checked) => onChange({ ...values, [purpose.code]: Boolean(checked) })}
            />
            <span className="grid gap-0.5">
              <span className="font-medium">{purpose.name}</span>
              {purpose.description && <span className="text-muted-foreground text-xs">{purpose.description}</span>}
              {info?.source && (
                <span className="text-muted-foreground text-xs">
                  {m.crm_consent_source({ source: CONSENT_SOURCE_TEXT[info.source]?.() ?? info.source })}
                  {info.updatedAt ? ` · ${formatDay(new Date(info.updatedAt).toISOString().slice(0, 10))}` : ""}
                </span>
              )}
            </span>
          </label>
        );
      })}
    </div>
  );
}
