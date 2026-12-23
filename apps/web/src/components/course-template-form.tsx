import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent } from "@capp/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { InUse } from "~/components/catalog.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import type { Pickers, Price, Template } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";

type VariantDraft = { code: string; name: string; priceCode: string };
type TierDraft = { afterEnrollments: string; priceCode: string };

const templateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  priceTag: z.string().trim().min(1).max(40),
  defaultPriceCode: z.string(),
  defaultAccountCode: z.string().regex(/^\d{4}$/),
  active: z.boolean(),
});

export function TemplateForm({
  orgSlug,
  template,
  prices,
  incomeAccounts,
  onDone,
}: {
  orgSlug: string;
  template: Template | undefined;
  prices: Price[];
  incomeAccounts: Pickers["incomeAccounts"];
  onDone: () => void;
}) {
  const refresh = useRefreshBooks();
  const priceId = useId();
  const accountId = useId();
  const activePrices = prices.filter((p) => !p.retiredOn);
  const [variants, setVariants] = useState<VariantDraft[]>(() =>
    (template?.variants ?? []).map((variant) => ({
      code: variant.code,
      name: variant.name,
      priceCode: variant.priceCode ?? "",
    })),
  );
  const [pricingTiers, setPricingTiers] = useState<TierDraft[]>(() =>
    (template?.pricingTiers ?? []).map((tier) => ({
      afterEnrollments: String(tier.afterEnrollments),
      priceCode: tier.priceCode,
    })),
  );
  const form = useAppForm({
    defaultValues: {
      code: template?.code ?? "",
      name: template?.name ?? "",
      priceTag: template?.priceTag ?? "corso",
      defaultPriceCode: template?.defaultPriceCode ?? "",
      defaultAccountCode: template?.defaultAccountCode ?? incomeAccounts[0]?.code ?? "",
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
          variants: variants
            .filter((row) => row.code.trim() && row.name.trim())
            .map((row) => ({
              code: row.code.trim(),
              name: row.name.trim(),
              priceCode: row.priceCode || null,
            })),
          pricingTiers: pricingTiers
            .filter((row) => Number(row.afterEnrollments) >= 1 && row.priceCode)
            .map((row) => ({
              afterEnrollments: Math.floor(Number(row.afterEnrollments)),
              priceCode: row.priceCode,
            })),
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
                {activePrices.map((price) => (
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
            {(field) => (
              <Field>
                <FieldLabel htmlFor={accountId}>{m.crs_default_account()}</FieldLabel>
                <NativeSelect
                  id={accountId}
                  className="w-full"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                >
                  <NativeSelectOption value="">—</NativeSelectOption>
                  {incomeAccounts.map((account) => (
                    <NativeSelectOption key={account.code} value={account.code}>
                      {account.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </form.AppField>
        </div>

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
              onClick={() => setVariants([...variants, { code: "", name: "", priceCode: "" }])}
            >
              <Plus aria-hidden /> {m.crs_add_variant()}
            </Button>
          </div>
          {variants.map((variant, index) => (
            <Card key={index}>
              <CardContent className="grid gap-3 pt-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>{m.dir_code()}</FieldLabel>
                    <Input
                      value={variant.code}
                      onChange={(event) =>
                        setVariants(
                          variants.map((row, at) => (at === index ? { ...row, code: event.target.value } : row)),
                        )
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel>{m.name_label()}</FieldLabel>
                    <Input
                      value={variant.name}
                      onChange={(event) =>
                        setVariants(
                          variants.map((row, at) => (at === index ? { ...row, name: event.target.value } : row)),
                        )
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>{m.crs_variant_price()}</FieldLabel>
                  <NativeSelect
                    className="w-full"
                    value={variant.priceCode}
                    onChange={(event) =>
                      setVariants(
                        variants.map((row, at) => (at === index ? { ...row, priceCode: event.target.value } : row)),
                      )
                    }
                  >
                    <NativeSelectOption value="">—</NativeSelectOption>
                    {activePrices.map((price) => (
                      <NativeSelectOption key={price.code} value={price.code}>
                        {price.name} · {formatCents(price.grossAmountCents)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-self-start text-muted-foreground"
                  onClick={() => setVariants(variants.filter((_, at) => at !== index))}
                >
                  <Trash2 aria-hidden /> {m.bk_remove_row()}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-medium text-sm">{m.crs_pricing_tiers()}</h3>
              <FieldDescription>{m.crs_pricing_tiers_hint()}</FieldDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPricingTiers([...pricingTiers, { afterEnrollments: "3", priceCode: "" }])}
            >
              <Plus aria-hidden /> {m.crs_add_tier()}
            </Button>
          </div>
          {pricingTiers.map((tier, index) => (
            <Card key={index}>
              <CardContent className="grid gap-3 pt-4 sm:grid-cols-[120px_1fr_auto] sm:items-end">
                <Field>
                  <FieldLabel>{m.crs_tier_after()}</FieldLabel>
                  <Input
                    type="number"
                    min={1}
                    value={tier.afterEnrollments}
                    onChange={(event) =>
                      setPricingTiers(
                        pricingTiers.map((row, at) =>
                          at === index ? { ...row, afterEnrollments: event.target.value } : row,
                        ),
                      )
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>{m.bk_field_price()}</FieldLabel>
                  <NativeSelect
                    className="w-full"
                    value={tier.priceCode}
                    onChange={(event) =>
                      setPricingTiers(
                        pricingTiers.map((row, at) => (at === index ? { ...row, priceCode: event.target.value } : row)),
                      )
                    }
                  >
                    <NativeSelectOption value="">—</NativeSelectOption>
                    {activePrices.map((price) => (
                      <NativeSelectOption key={price.code} value={price.code}>
                        {price.name} · {formatCents(price.grossAmountCents)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={m.bk_remove_row()}
                  onClick={() => setPricingTiers(pricingTiers.filter((_, at) => at !== index))}
                >
                  <Trash2 aria-hidden />
                </Button>
              </CardContent>
            </Card>
          ))}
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
