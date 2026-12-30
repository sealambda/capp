import { courseVariantSchema } from "@capp/api/schemas";
import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { FieldDescription, FieldGroup } from "@capp/ui/components/field";
import { NativeSelectOption } from "@capp/ui/components/native-select";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { MoreDetails, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { InUse } from "~/components/catalog.tsx";
import { submit, useAppForm, wholeNumber } from "~/components/form.tsx";
import { codeFrom } from "~/lib/codes.ts";
import type { Pickers, Price, Template } from "~/lib/courses.ts";
import { parseEuros } from "~/lib/money.ts";
import { client } from "~/lib/orpc.ts";
import { isRetired } from "~/lib/prices.ts";

const templateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  defaultPriceCode: z.string(),
  defaultAccountCode: z.string().min(1),
  variants: z.array(courseVariantSchema.extend({ code: z.string(), priceCode: z.string() })),
  outingGrants: z.array(
    z.object({
      bucket: z.string().trim().min(1).max(40),
      count: wholeNumber(1, 100),
      faceValueEuro: z.string(),
    }),
  ),
  active: z.boolean(),
});

export function TemplateForm({
  orgSlug,
  template,
  takenCodes,
  prices,
  incomeAccounts,
  onDone,
}: {
  orgSlug: string;
  template: Template | undefined;
  takenCodes: string[];
  prices: Price[];
  incomeAccounts: Pickers["incomeAccounts"];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const form = useAppForm({
    defaultValues: {
      name: template?.name ?? "",
      defaultPriceCode: template?.defaultPriceCode ?? "",
      defaultAccountCode: template?.defaultAccountCode ?? incomeAccounts[0]?.code ?? "",
      variants: (template?.variants ?? []).map(({ code, name, priceCode }) => ({
        code,
        name,
        priceCode: priceCode ?? "",
      })),
      outingGrants: (template?.outingGrants ?? []).map(({ bucket, count, faceValueCents }) => ({
        bucket,
        count: String(count),
        faceValueEuro: faceValueCents !== null ? (faceValueCents / 100).toFixed(2) : "",
      })),
      active: template?.active ?? true,
    },
    validators: { onChange: templateSchema },
    onSubmit: async ({ value }) => {
      try {
        // What had a code keeps it: enrolments and the API know it by that.
        const variantCodes = value.variants.map(({ code }) => code);
        await client.courses.saveTemplate({
          orgSlug,
          ...(template ? { id: template.id } : {}),
          ...value,
          outingGrants: value.outingGrants.map((grant) => ({
            bucket: grant.bucket.trim(),
            count: Number(grant.count),
            faceValueCents: grant.faceValueEuro.trim() ? (parseEuros(grant.faceValueEuro) ?? null) : null,
          })),
          code: template?.code ?? codeFrom(value.name, takenCodes),
          variants: value.variants.map((variant, index) => {
            if (!variant.code) variantCodes[index] = codeFrom(variant.name, variantCodes);
            return { ...variant, code: variantCodes[index] ?? variant.code };
          }),
        });
        await refresh();
        toast.success(m.dir_saved());
        onDone();
      } catch (error) {
        showError(error);
      }
    },
  });
  // A retired price leaves the list, except where it is the one linked: it has to be seen to be replaced.
  const priceOptions = (linked: string) => (
    <>
      <NativeSelectOption value="">—</NativeSelectOption>
      {prices
        .filter((price) => price.code === linked || !isRetired(price))
        .map((price) => (
          <NativeSelectOption key={price.code} value={price.code}>
            {price.name} · {formatCents(price.grossAmountCents)}
          </NativeSelectOption>
        ))}
    </>
  );
  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="name">{(field) => <field.TextField label={m.name_label()} />}</form.AppField>
        <form.AppField name="defaultPriceCode">
          {(field) => (
            <field.SelectField label={m.crs_default_price()}>{priceOptions(field.state.value)}</field.SelectField>
          )}
        </form.AppField>
        <form.AppField name="outingGrants" mode="array">
          {(rows) => (
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-medium text-sm">{m.crs_outing_grants()}</h3>
                  <FieldDescription>{m.crs_included_outings_hint()}</FieldDescription>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => rows.pushValue({ bucket: "", count: "1", faceValueEuro: "" })}
                >
                  <Plus aria-hidden /> {m.crs_outing_grants_add()}
                </Button>
              </div>
              {rows.state.value.map((_: unknown, index: number) => (
                <Card key={index} role="group" aria-label={`${m.crs_outing_grants()} ${index + 1}`}>
                  <CardContent className="grid gap-3 pt-4 sm:grid-cols-3">
                    <form.AppField name={`outingGrants[${index}].bucket`}>
                      {(field) => <field.TextField label={m.crs_outing_bucket()} placeholder="nytec" />}
                    </form.AppField>
                    <form.AppField name={`outingGrants[${index}].count`}>
                      {(field) => <field.TextField label={m.crs_outing_count()} type="number" min={1} max={100} />}
                    </form.AppField>
                    <form.AppField name={`outingGrants[${index}].faceValueEuro`}>
                      {(field) => <field.TextField label={m.crs_outing_face_value()} placeholder="50.00" />}
                    </form.AppField>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="justify-self-start text-muted-foreground sm:col-span-3"
                      onClick={() => rows.removeValue(index)}
                    >
                      <Trash2 aria-hidden /> {m.bk_remove_row()}
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </form.AppField>
        <form.AppField name="variants" mode="array">
          {(rows) => (
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-medium text-sm">{m.crs_variants()}</h3>
                  <FieldDescription>{m.crs_variants_hint()}</FieldDescription>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => rows.pushValue({ code: "", name: "", priceCode: "" })}
                >
                  <Plus aria-hidden /> {m.crs_add_variant()}
                </Button>
              </div>
              {rows.state.value.map((_: unknown, index: number) => (
                // Rows have no identity of their own: the index is their key.
                <Card key={index} role="group" aria-label={`${m.crs_variants()} ${index + 1}`}>
                  <CardContent className="grid gap-3 pt-4">
                    <form.AppField name={`variants[${index}].name`}>
                      {(field) => <field.TextField label={m.name_label()} />}
                    </form.AppField>
                    <form.AppField name={`variants[${index}].priceCode`}>
                      {(field) => (
                        <field.SelectField label={m.crs_variant_price()}>
                          {priceOptions(field.state.value)}
                        </field.SelectField>
                      )}
                    </form.AppField>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="justify-self-start text-muted-foreground"
                      onClick={() => rows.removeValue(index)}
                    >
                      <Trash2 aria-hidden /> {m.bk_remove_row()}
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </form.AppField>

        <MoreDetails>
          <form.AppField name="defaultAccountCode">
            {(field) => (
              <field.SelectField label={m.crs_default_account()}>
                <NativeSelectOption value="">—</NativeSelectOption>
                {incomeAccounts.map((account) => (
                  <NativeSelectOption key={account.code} value={account.code}>
                    {account.name}
                  </NativeSelectOption>
                ))}
              </field.SelectField>
            )}
          </form.AppField>
          <form.AppField name="active">
            {(field) => <InUse value={field.state.value} onChange={field.handleChange} />}
          </form.AppField>
        </MoreDetails>
        <form.AppForm>
          <form.SubmitButton>{m.dir_save()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
