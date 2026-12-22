import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { useId } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Chips, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { InUse } from "~/components/catalog.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import type { Price, Template } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";

const templateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["standard", "patente"]),
  priceTag: z.string().trim().min(1).max(40),
  defaultPriceCode: z.string(),
  defaultAccountCode: z.string().regex(/^\d{4}$/),
  active: z.boolean(),
});

export function TemplateForm({
  orgSlug,
  template,
  prices,
  onDone,
}: {
  orgSlug: string;
  template: Template | undefined;
  prices: Price[];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const priceId = useId();
  const coursePrices = prices.filter((p) => p.tags.includes("corso") && !p.retiredOn);
  const form = useAppForm({
    defaultValues: {
      code: template?.code ?? "",
      name: template?.name ?? "",
      kind: (template?.kind ?? "standard") as "standard" | "patente",
      priceTag: template?.priceTag ?? "corso",
      defaultPriceCode: template?.defaultPriceCode ?? "",
      defaultAccountCode: template?.defaultAccountCode ?? "4030",
      active: template?.active ?? true,
    },
    validators: { onChange: templateSchema },
    onSubmit: async ({ value }) => {
      try {
        await client.courses.saveTemplate({
          orgSlug,
          ...(template ? { id: template.id } : {}),
          ...value,
          defaultPriceCode: value.defaultPriceCode || null,
        });
        await refresh();
        toast.success(m.dir_saved());
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="code">{(field) => <field.TextField label={m.dir_code()} />}</form.AppField>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="kind">
          {(field) => (
            <Chips
              label={m.crs_kind()}
              value={field.state.value}
              options={[
                { value: "standard", label: m.crs_kind_standard() },
                { value: "patente", label: m.crs_kind_patente() },
              ]}
              onChange={(next) => {
                field.handleChange(next as "standard" | "patente");
                form.setFieldValue("defaultAccountCode", next === "patente" ? "4020" : "4030");
              }}
            />
          )}
        </form.AppField>
        <form.AppField name="defaultPriceCode">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={priceId}>{m.crs_default_price()}</FieldLabel>
              <NativeSelect
                id={priceId}
                className="w-full"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
              >
                <NativeSelectOption value="">—</NativeSelectOption>
                {coursePrices.map((price) => (
                  <NativeSelectOption key={price.code} value={price.code}>
                    {price.name} · {formatCents(price.grossAmountCents)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
        </form.AppField>
        <div className="grid gap-4 sm:grid-cols-2">
          <form.AppField name="priceTag">{(field) => <field.TextField label={m.crs_price_tag()} />}</form.AppField>
          <form.AppField name="defaultAccountCode">
            {(field) => <field.TextField label={m.crs_default_account()} />}
          </form.AppField>
        </div>
        <form.AppField name="active">
          {(field) => <InUse value={field.state.value} onChange={field.handleChange} />}
        </form.AppField>
        <form.AppForm>
          <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
