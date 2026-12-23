import type { AppRouterClient } from "@capp/api";
import { computeTransferReference, isMinorOn } from "@capp/core";
import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Separator } from "@capp/ui/components/separator";
import { useStore } from "@tanstack/react-form";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, CircleAlert, ExternalLink, X } from "lucide-react";
import { useRef, useState } from "react";
import { z } from "zod";
import { Chips, showError, today } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { LanguageSwitcher } from "~/components/language-switcher.tsx";
import { Logo } from "~/components/logo.tsx";
import { certFileErrorMessage, PaymentInstructionsPanel, useIdempotencyKey } from "~/components/membership.tsx";
import { SourceLink } from "~/components/source-link.tsx";
import { ALLOWED_CERT_ACCEPT, type CertFileError, fileToUploadPayload, validateCertFile } from "~/lib/files.ts";
import { client, orpc } from "~/lib/orpc.ts";

type Offerings = Awaited<ReturnType<AppRouterClient["publicJoin"]["getOfferings"]>>;

export const Route = createFileRoute("/join/$orgSlug")({
  loader: async ({ context: { queryClient }, params: { orgSlug } }) => {
    try {
      return await queryClient.ensureQueryData(orpc.publicJoin.getOfferings.queryOptions({ input: { orgSlug } }));
    } catch {
      return null;
    }
  },
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData
          ? `${m.join_title({ orgName: loaderData.orgName })} · capp`
          : `${m.join_not_found_title()} · capp`,
      },
    ],
  }),
  pendingComponent: () => <div className="mx-auto max-w-2xl p-6 text-muted-foreground text-sm">{m.join_loading()}</div>,
  component: PublicJoinPage,
});

function PublicJoinPage() {
  const { orgSlug } = Route.useParams();
  const offerings = Route.useLoaderData();

  return (
    <div className="mx-auto grid max-w-2xl gap-6 px-4 py-6 sm:py-10">
      <header className="flex items-center justify-between gap-2">
        <Logo />
        <LanguageSwitcher />
      </header>

      {!offerings ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden />
          <AlertTitle>{m.join_not_found_title()}</AlertTitle>
          <AlertDescription>{m.join_not_found_description()}</AlertDescription>
        </Alert>
      ) : (
        <JoinFormContainer orgSlug={orgSlug} offerings={offerings} />
      )}

      <footer className="flex justify-center">
        <SourceLink />
      </footer>
    </div>
  );
}

interface SubmittedSummary {
  totalCents: number;
  transferReference: string;
  paymentMethodHint: "bank_transfer" | "cash";
  cardNames: string[];
}

function JoinFormContainer({ orgSlug, offerings }: { orgSlug: string; offerings: Offerings }) {
  const [submitted, setSubmitted] = useState<SubmittedSummary | null>(null);
  const [certFile, setCertFile] = useState<File | null>(null);
  const [certFileError, setCertFileError] = useState<CertFileError | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const idempotency = useIdempotencyKey();
  const onDate = today();

  const defaultCards = offerings.cards.filter((c) => c.isBase).map((c) => c.code);
  const joinSchema = z
    .object({
      forWhom: z.enum(["self", "minor"]),
      selectedCards: z.array(z.string()).min(1, m.validation_cards_required()),
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      birthDate: z.iso.date(),
      birthPlace: z.string().trim().min(1).max(120),
      birthProvince: z.string().trim().max(40),
      taxCode: z.string().trim().max(32),
      guardianName: z.string().trim().max(120),
      address: z.string().trim().min(1).max(200),
      postalCode: z.string().trim().min(1).max(20),
      city: z.string().trim().min(1).max(120),
      province: z.string().trim().max(40),
      country: z.string().trim().min(1).max(80),
      email: z.email().max(254),
      phone: z.string().trim().min(5).max(40),
      initiative: z.string().trim().max(200),
      paymentMethodHint: z.enum(["bank_transfer", "cash"]),
      certKind: z.enum(["non_agonistico", "agonistico"]),
      certIssuedOn: z.string().trim(),
      hasCertFile: z.boolean(),
      statuteAccepted: z.boolean(),
      consents: z.record(z.string(), z.boolean()),
    })
    .superRefine((val, ctx) => {
      if (val.birthDate && val.birthDate > onDate) {
        ctx.addIssue({ code: "custom", path: ["birthDate"], message: m.validation_future_date() });
      }
      const needsGuardian = val.forWhom === "minor" || (val.birthDate !== "" && isMinorOn(val.birthDate, onDate));
      if (needsGuardian && !val.guardianName.trim()) {
        ctx.addIssue({ code: "custom", path: ["guardianName"], message: m.validation_guardian_required() });
      }
      if (val.hasCertFile && !val.certIssuedOn) {
        ctx.addIssue({ code: "custom", path: ["certIssuedOn"], message: m.validation_cert_date_required() });
      }
      if (val.certIssuedOn) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(val.certIssuedOn)) {
          ctx.addIssue({ code: "custom", path: ["certIssuedOn"], message: m.validation_date() });
        } else if (val.certIssuedOn > onDate) {
          ctx.addIssue({ code: "custom", path: ["certIssuedOn"], message: m.validation_future_date() });
        }
      }
      if (!val.statuteAccepted) {
        ctx.addIssue({ code: "custom", path: ["statuteAccepted"], message: m.validation_statute_required() });
      }
    });

  const form = useAppForm({
    defaultValues: {
      forWhom: "self" as "self" | "minor",
      selectedCards: defaultCards,
      firstName: "",
      lastName: "",
      birthDate: "",
      birthPlace: "",
      birthProvince: "",
      taxCode: "",
      guardianName: "",
      address: "",
      postalCode: "",
      city: "",
      province: "",
      country: "IT",
      email: "",
      phone: "",
      initiative: "",
      paymentMethodHint: "bank_transfer" as "bank_transfer" | "cash",
      certKind: "non_agonistico" as "non_agonistico" | "agonistico",
      certIssuedOn: "",
      hasCertFile: false,
      statuteAccepted: false,
      consents: {} as Record<string, boolean>,
    },
    validators: { onChange: joinSchema },
    onSubmit: async ({ value }) => {
      if (certFileError) return;
      try {
        const medicalCert =
          certFile && value.certIssuedOn
            ? { ...(await fileToUploadPayload(certFile)), issuedOn: value.certIssuedOn, kind: value.certKind }
            : undefined;
        await client.publicJoin.submitRequest({
          orgSlug,
          idempotencyKey: idempotency.get(),
          payload: {
            firstName: value.firstName,
            lastName: value.lastName,
            birthDate: value.birthDate,
            birthPlace: value.birthPlace,
            birthProvince: value.birthProvince || undefined,
            taxCode: value.taxCode || undefined,
            address: value.address,
            postalCode: value.postalCode,
            city: value.city,
            province: value.province || undefined,
            country: value.country,
            phone: value.phone,
            email: value.email,
            guardianName: value.guardianName || undefined,
            initiative: value.initiative || undefined,
            statuteAccepted: true,
            consents: value.consents,
            ...(offerings.legalDocs?.privacyNoticeVersion
              ? { privacyNoticeVersion: offerings.legalDocs.privacyNoticeVersion }
              : {}),
            seasonYear: offerings.defaultSeasonYear,
            cards: value.selectedCards,
            paymentMethodHint: value.paymentMethodHint,
            medicalCert,
          },
        });
        const totalCents = value.selectedCards.reduce(
          (sum, code) => sum + (offerings.cards.find((c) => c.code === code)?.priceCents ?? 0),
          0,
        );
        const displayName = `${value.firstName.trim()} ${value.lastName.trim()}`.trim();
        const transferReference = computeTransferReference({
          seasonYear: offerings.defaultSeasonYear,
          cardCodes: value.selectedCards,
          cardTypes: offerings.cards,
          displayName,
        });
        const cardNames = value.selectedCards.map((code) => offerings.cards.find((c) => c.code === code)?.name ?? code);
        idempotency.rotate();
        setSubmitted({
          totalCents,
          transferReference,
          paymentMethodHint: value.paymentMethodHint,
          cardNames,
        });
      } catch (error) {
        showError(error);
      }
    },
  });

  const selectedCards = useStore(form.store, (s) => s.values.selectedCards);
  const forWhom = useStore(form.store, (s) => s.values.forWhom);
  const birthDate = useStore(form.store, (s) => s.values.birthDate);
  const attempted = useStore(form.store, (s) => s.submissionAttempts > 0);
  const minorDetected = Boolean(birthDate && isMinorOn(birthDate, onDate));
  const showGuardian = forWhom === "minor" || minorDetected;

  const totalCents = selectedCards.reduce(
    (sum, code) => sum + (offerings.cards.find((c) => c.code === code)?.priceCents ?? 0),
    0,
  );

  if (submitted) {
    return (
      <div className="grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="size-5 text-primary" aria-hidden />
              <h1>{m.join_received_title()}</h1>
            </CardTitle>
            <CardDescription>{m.join_received_description()}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="flex flex-wrap gap-1.5">
              {submitted.cardNames.map((name) => (
                <Badge key={name} variant="secondary">
                  {name} · {offerings.defaultSeasonYear}
                </Badge>
              ))}
            </div>
            <div className="grid gap-1.5 text-sm">
              <h2 className="font-medium">{m.join_next_steps_title()}</h2>
              <ol className="list-inside list-decimal space-y-1 text-muted-foreground">
                <li>{m.join_next_step_review()}</li>
                <li>{m.join_next_step_pay()}</li>
              </ol>
            </div>
            <Link
              to="/auth/sign-in"
              search={{ redirect: `/org/${orgSlug}/me` }}
              className={buttonVariants({ variant: "outline", className: "justify-self-start" })}
            >
              {m.join_sign_in_cta()}
            </Link>
          </CardContent>
        </Card>

        <PaymentInstructionsPanel
          totalCents={submitted.totalCents}
          bankTransfer={offerings.bankTransfer}
          transferReference={submitted.transferReference}
          paymentMethodHint={submitted.paymentMethodHint}
        />
      </div>
    );
  }

  const statuteUrl = offerings.legalDocs?.statuteUrl?.trim() || null;
  const privacyUrl = offerings.legalDocs?.privacyPolicyUrl?.trim() || null;

  return (
    <>
      <Alert>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{m.join_already_member()}</span>
          <Link
            to="/auth/sign-in"
            search={{ redirect: `/org/${orgSlug}/me` }}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            {m.join_sign_in_cta()}
          </Link>
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>
            <h1>{m.join_title({ orgName: offerings.orgName })}</h1>
          </CardTitle>
          <CardDescription>{m.join_season({ year: String(offerings.defaultSeasonYear) })}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit(form)} noValidate>
            <FieldGroup className="gap-8">
              {/* 1. Membership cards */}
              <FieldSet>
                <FieldLegend>{m.join_section_cards()}</FieldLegend>
                <FieldDescription>{m.join_section_cards_hint()}</FieldDescription>
                <form.AppField name="selectedCards">
                  {(field) => {
                    const err = attempted
                      ? (field.state.meta.errors[0] as { message?: string } | undefined)
                      : undefined;
                    const toggleCard = (code: string) => {
                      const cur = field.state.value;
                      field.handleChange(cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]);
                    };
                    return (
                      <div className="grid gap-2">
                        {offerings.cards.map((card) => (
                          <label
                            key={card.code}
                            htmlFor={`join-card-${card.code}`}
                            className="flex min-h-11 items-start justify-between gap-3 rounded-lg border p-3 text-sm"
                          >
                            <span className="flex items-start gap-2.5">
                              <Checkbox
                                id={`join-card-${card.code}`}
                                checked={field.state.value.includes(card.code)}
                                disabled={card.isBase}
                                onCheckedChange={() => toggleCard(card.code)}
                              />
                              <span className="grid gap-0.5">
                                <span className="flex flex-wrap items-center gap-1.5 font-medium">
                                  <span>{card.name}</span>
                                  {card.isBase && <Badge variant="secondary">{m.join_card_base_note()}</Badge>}
                                  {card.requiresMedicalCert && (
                                    <Badge variant="outline">{m.join_card_cert_required()}</Badge>
                                  )}
                                </span>
                                {card.description && (
                                  <span className="text-muted-foreground text-xs">{card.description}</span>
                                )}
                              </span>
                            </span>
                            <span className="shrink-0 font-medium tabular-nums">
                              {card.priceCents !== null ? formatCents(card.priceCents) : "—"}
                            </span>
                          </label>
                        ))}
                        <div className="flex justify-between pt-1 font-semibold text-sm tabular-nums">
                          <span>{m.join_total()}</span>
                          <span>{formatCents(totalCents)}</span>
                        </div>
                        {err?.message && <FieldError>{err.message}</FieldError>}
                      </div>
                    );
                  }}
                </form.AppField>
              </FieldSet>

              <Separator />

              {/* 2. Who is joining */}
              <FieldSet>
                <FieldLegend className="flex flex-wrap items-center gap-2">
                  <span>{m.join_section_who()}</span>
                  {minorDetected && <Badge variant="secondary">{m.join_minor_badge()}</Badge>}
                </FieldLegend>
                <form.AppField name="forWhom">
                  {(field) => (
                    <Chips
                      label={m.join_for_label()}
                      value={field.state.value}
                      options={[
                        { value: "self", label: m.join_for_self() },
                        { value: "minor", label: m.join_for_minor() },
                      ]}
                      onChange={(value) => field.handleChange(value === "minor" ? "minor" : "self")}
                    />
                  )}
                </form.AppField>
                <div className="grid gap-3 sm:grid-cols-2">
                  <form.AppField name="firstName">
                    {(field) => <field.TextField label={m.crm_first_name()} autoComplete="given-name" />}
                  </form.AppField>
                  <form.AppField name="lastName">
                    {(field) => <field.TextField label={m.crm_last_name()} autoComplete="family-name" />}
                  </form.AppField>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <form.AppField name="birthDate">
                    {(field) => (
                      <field.TextField label={m.crm_birth_date()} type="date" max={onDate} autoComplete="bday" />
                    )}
                  </form.AppField>
                  <form.AppField name="birthPlace">
                    {(field) => <field.TextField label={m.crm_birth_place()} autoComplete="off" />}
                  </form.AppField>
                  <form.AppField name="birthProvince">
                    {(field) => <field.TextField label={m.crm_birth_province()} autoComplete="off" maxLength={40} />}
                  </form.AppField>
                </div>
                <form.AppField name="taxCode">
                  {(field) => (
                    <field.TextField
                      label={m.join_tax_code_optional()}
                      autoComplete="off"
                      transform={(value) => value.toUpperCase()}
                    />
                  )}
                </form.AppField>
                {showGuardian && (
                  <form.AppField name="guardianName">
                    {(field) => (
                      <field.TextField
                        label={m.crm_guardian_name()}
                        description={m.join_guardian_required_hint()}
                        autoComplete="name"
                      />
                    )}
                  </form.AppField>
                )}
              </FieldSet>

              <Separator />

              {/* 3. Residence */}
              <FieldSet>
                <FieldLegend>{m.join_section_residence()}</FieldLegend>
                <form.AppField name="address">
                  {(field) => <field.TextField label={m.crm_street()} autoComplete="street-address" />}
                </form.AppField>
                <div className="grid gap-3 sm:grid-cols-4">
                  <form.AppField name="postalCode">
                    {(field) => (
                      <field.TextField label={m.crm_postal_code()} autoComplete="postal-code" inputMode="numeric" />
                    )}
                  </form.AppField>
                  <form.AppField name="city">
                    {(field) => <field.TextField label={m.crm_city()} autoComplete="address-level2" />}
                  </form.AppField>
                  <form.AppField name="province">
                    {(field) => <field.TextField label={m.crm_province()} autoComplete="address-level1" />}
                  </form.AppField>
                  <form.AppField name="country">
                    {(field) => <field.TextField label={m.crm_country()} autoComplete="country" />}
                  </form.AppField>
                </div>
              </FieldSet>

              <Separator />

              {/* 4. Contacts */}
              <FieldSet>
                <FieldLegend>{m.join_section_contacts()}</FieldLegend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <form.AppField name="email">
                    {(field) => <field.TextField label={m.email_label()} type="email" autoComplete="email" />}
                  </form.AppField>
                  <form.AppField name="phone">
                    {(field) => <field.TextField label={m.dir_phone()} type="tel" inputMode="tel" autoComplete="tel" />}
                  </form.AppField>
                </div>
                <form.AppField name="initiative">
                  {(field) => <field.TextField label={m.join_initiative_label()} autoComplete="off" />}
                </form.AppField>
              </FieldSet>

              <Separator />

              {/* 5. Payment preference */}
              <FieldSet>
                <FieldLegend>{m.join_section_payment()}</FieldLegend>
                <FieldDescription>{m.join_payment_hint()}</FieldDescription>
                <form.AppField name="paymentMethodHint">
                  {(field) => (
                    <Chips
                      label={m.join_section_payment()}
                      value={field.state.value}
                      options={[
                        { value: "bank_transfer", label: m.join_pay_bank_transfer() },
                        { value: "cash", label: m.join_pay_cash() },
                      ]}
                      onChange={(value) => field.handleChange(value === "cash" ? "cash" : "bank_transfer")}
                    />
                  )}
                </form.AppField>
              </FieldSet>

              <Separator />

              {/* 6. Medical certificate (optional now, validated immediately when chosen) */}
              <FieldSet>
                <FieldLegend>{m.join_section_cert()}</FieldLegend>
                <FieldDescription>{m.join_section_cert_hint()}</FieldDescription>
                <div className="grid gap-3 sm:grid-cols-2">
                  <form.AppField name="certKind">
                    {(field) => (
                      <Field>
                        <FieldLabel htmlFor="j-med-kind">{m.med_kind_label()}</FieldLabel>
                        <NativeSelect
                          id="j-med-kind"
                          className="w-full"
                          value={field.state.value}
                          onChange={(e) =>
                            field.handleChange(e.target.value === "agonistico" ? "agonistico" : "non_agonistico")
                          }
                        >
                          <NativeSelectOption value="non_agonistico">{m.med_kind_non_agonistico()}</NativeSelectOption>
                          <NativeSelectOption value="agonistico">{m.med_kind_agonistico()}</NativeSelectOption>
                        </NativeSelect>
                        <FieldDescription>{m.med_kind_hint()}</FieldDescription>
                      </Field>
                    )}
                  </form.AppField>
                  <form.AppField name="certIssuedOn">
                    {(field) => (
                      <field.TextField label={m.med_issued_on()} type="date" max={onDate} autoComplete="off" />
                    )}
                  </form.AppField>
                </div>
                <Field data-invalid={certFileError ? true : undefined}>
                  <FieldLabel htmlFor="j-med-file">{m.med_file_label()}</FieldLabel>
                  <Input
                    ref={fileInputRef}
                    id="j-med-file"
                    type="file"
                    accept={ALLOWED_CERT_ACCEPT}
                    aria-invalid={certFileError ? true : undefined}
                    onChange={(e) => {
                      const picked = e.target.files?.[0] ?? null;
                      if (!picked) {
                        setCertFile(null);
                        setCertFileError(null);
                        form.setFieldValue("hasCertFile", false);
                        return;
                      }
                      const fileErr = validateCertFile(picked);
                      if (fileErr) {
                        setCertFile(null);
                        setCertFileError(fileErr);
                        form.setFieldValue("hasCertFile", false);
                        if (fileInputRef.current) fileInputRef.current.value = "";
                      } else {
                        setCertFileError(null);
                        setCertFile(picked);
                        form.setFieldValue("hasCertFile", true);
                      }
                    }}
                  />
                  {certFile && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
                      <span>{m.join_cert_file_selected({ name: certFile.name })}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setCertFile(null);
                          setCertFileError(null);
                          form.setFieldValue("hasCertFile", false);
                          if (fileInputRef.current) fileInputRef.current.value = "";
                        }}
                      >
                        <X aria-hidden /> {m.join_cert_remove_file()}
                      </Button>
                    </div>
                  )}
                  {certFileError && <FieldError>{certFileErrorMessage(certFileError)}</FieldError>}
                </Field>
              </FieldSet>

              <Separator />

              {/* 7. Statute & privacy consents */}
              <FieldSet>
                <FieldLegend>{m.join_section_consents()}</FieldLegend>
                <form.AppField name="statuteAccepted">
                  {(field) => {
                    const err = attempted
                      ? (field.state.meta.errors[0] as { message?: string } | undefined)
                      : undefined;
                    return (
                      <Field data-invalid={err ? true : undefined}>
                        <label htmlFor="j-statute" className="flex items-start gap-2.5 text-sm">
                          <Checkbox
                            id="j-statute"
                            checked={field.state.value}
                            aria-invalid={err ? true : undefined}
                            onCheckedChange={(v) => field.handleChange(Boolean(v))}
                          />
                          <span>
                            {m.join_statute_consent_prefix()}{" "}
                            {statuteUrl ? (
                              <a
                                href={statuteUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 underline underline-offset-4"
                              >
                                {m.join_statute_link_label()}
                                <ExternalLink className="size-3" aria-hidden />
                              </a>
                            ) : (
                              m.join_statute_link_label()
                            )}{" "}
                            {m.join_statute_consent_and()}{" "}
                            {privacyUrl ? (
                              <a
                                href={privacyUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 underline underline-offset-4"
                              >
                                {m.join_privacy_link_label()}
                                <ExternalLink className="size-3" aria-hidden />
                              </a>
                            ) : (
                              m.join_privacy_link_label()
                            )}
                            .
                          </span>
                        </label>
                        {!statuteUrl && !privacyUrl && (
                          <FieldDescription>{m.join_statute_available_note()}</FieldDescription>
                        )}
                        {err?.message && <FieldError>{err.message}</FieldError>}
                      </Field>
                    );
                  }}
                </form.AppField>

                <form.AppField name="consents">
                  {(field) => (
                    <div className="grid gap-3">
                      {(offerings.consentPurposes ?? []).map((purpose) => (
                        <label
                          key={purpose.code}
                          htmlFor={`j-consent-${purpose.code}`}
                          className="flex items-start gap-2.5 text-sm"
                        >
                          <Checkbox
                            id={`j-consent-${purpose.code}`}
                            checked={Boolean(field.state.value[purpose.code])}
                            onCheckedChange={(v) =>
                              field.handleChange({ ...field.state.value, [purpose.code]: Boolean(v) })
                            }
                          />
                          <span className="grid gap-0.5">
                            <span>{purpose.name}</span>
                            {purpose.description && (
                              <span className="text-muted-foreground text-xs">{purpose.description}</span>
                            )}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </form.AppField>
              </FieldSet>

              <form.AppForm>
                <form.SubmitButton size="lg" className="w-full sm:w-auto sm:justify-self-start">
                  {m.join_submit()}
                </form.SubmitButton>
              </form.AppForm>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </>
  );
}
