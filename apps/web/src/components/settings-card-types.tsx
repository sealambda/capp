import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Separator } from "@capp/ui/components/separator";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { showError } from "~/components/bookkeeping.tsx";
import { toPartyCode } from "~/components/directory.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";

const wholeNumber = (min: number, max: number) =>
  z.string().refine((text) => /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max, {
    error: () => m.validation_range({ min, max }),
  });
const cardTypeSchema = z.object({
  code: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(300),
  federationPartyCode: z.string(),
  periodEndMonth: wholeNumber(1, 12),
  periodEndDay: wholeNumber(1, 31),
  graceDays: wholeNumber(0, 90),
  isBase: z.boolean(),
  requiresMedicalCert: z.boolean(),
});

export function CardTypesCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.listCardTypes.queryOptions({ input: { orgSlug } });
  const { data: cardTypes } = useQuery(options);
  const { data: pickers } = useQuery(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }));
  const federations = pickers?.federations.filter((f) => Boolean(f.code)) ?? [];

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: options.queryKey }),
      queryClient.invalidateQueries({ queryKey: orpc.bookkeeping.getPickers.key() }),
    ]);

  const form = useAppForm({
    defaultValues: {
      code: "",
      name: "",
      description: "",
      federationPartyCode: "",
      periodEndMonth: "12",
      periodEndDay: "31",
      graceDays: "0",
      isBase: false,
      requiresMedicalCert: false,
    },
    validators: { onChange: cardTypeSchema },
    onSubmit: async ({ value, formApi }) => {
      try {
        await client.memberships.createCardType({
          orgSlug,
          ...value,
          description: value.description || null,
          federationPartyCode: value.federationPartyCode || null,
          periodEndMonth: Number(value.periodEndMonth),
          periodEndDay: Number(value.periodEndDay),
          graceDays: Number(value.graceDays),
          sortOrder: (cardTypes?.length ?? 0) * 10,
          active: true,
        });
        formApi.reset();
        await invalidate();
        toast.success(m.dir_saved());
      } catch (error) {
        showError(error);
      }
    },
  });

  const updateMut = useMutation({
    mutationFn: (payload: Parameters<typeof client.memberships.updateCardType>[0]) =>
      client.memberships.updateCardType(payload),
    onError: showError,
    onSuccess: async () => {
      await invalidate();
      toast.success(m.dir_saved());
    },
  });

  const deleteMut = useMutation({
    mutationFn: (cardCode: string) => client.memberships.deleteCardType({ orgSlug, code: cardCode }),
    onError: showError,
    onSuccess: async () => {
      await invalidate();
      toast.success(m.dir_saved());
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_cards_title()}</h2>
        </CardTitle>
        <CardDescription>{m.settings_cards_description()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ul className="grid gap-2">
          {(cardTypes ?? []).map((card) => (
            <li key={card.id}>
              <Item variant="outline">
                <ItemContent>
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    <span>{card.name}</span>
                    <code className="text-muted-foreground text-xs">{card.code}</code>
                    {card.isBase && <Badge variant="secondary">{m.settings_card_is_base()}</Badge>}
                    {card.federationPartyCode && <Badge variant="outline">{card.federationPartyCode}</Badge>}
                    {!card.active && <Badge variant="outline">{m.settings_inactive()}</Badge>}
                  </ItemTitle>
                  <ItemDescription>
                    {[
                      card.description,
                      `${String(card.periodEndDay).padStart(2, "0")}/${String(card.periodEndMonth).padStart(2, "0")}`,
                      card.graceDays > 0 ? `+${card.graceDays}d` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="flex flex-wrap items-center gap-3 text-xs">
                  <label htmlFor={`ct-cert-${card.code}`} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`ct-cert-${card.code}`}
                      checked={card.requiresMedicalCert}
                      onCheckedChange={(v) =>
                        updateMut.mutate({ orgSlug, code: card.code, requiresMedicalCert: Boolean(v) })
                      }
                    />
                    <span>{m.settings_card_requires_cert()}</span>
                  </label>
                  <label htmlFor={`ct-active-${card.code}`} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`ct-active-${card.code}`}
                      checked={card.active}
                      onCheckedChange={(v) => updateMut.mutate({ orgSlug, code: card.code, active: Boolean(v) })}
                    />
                    <span>{m.settings_card_active()}</span>
                  </label>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={m.settings_card_delete()}
                    disabled={deleteMut.isPending}
                    onClick={() => void deleteMut.mutate(card.code)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </ItemActions>
              </Item>
            </li>
          ))}
        </ul>

        <Separator />
        <form className="grid gap-3 sm:max-w-xl" onSubmit={submit(form)} noValidate>
          <div className="grid gap-2 sm:grid-cols-2">
            <form.AppField name="code">
              {(field) => <field.TextField label={m.settings_card_code()} placeholder="CSEN" transform={toPartyCode} />}
            </form.AppField>
            <form.AppField name="name">{(field) => <field.TextField label={m.settings_card_name()} />}</form.AppField>
          </div>
          <form.AppField name="description">
            {(field) => <field.TextField label={m.settings_card_description()} />}
          </form.AppField>
          <form.AppField name="federationPartyCode">
            {(field) => (
              <Field>
                <FieldLabel htmlFor="ct-fed">{m.settings_card_federation()}</FieldLabel>
                <NativeSelect
                  id="ct-fed"
                  className="w-full"
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                >
                  <NativeSelectOption value="">{m.settings_card_federation_none()}</NativeSelectOption>
                  {federations.map((fed) => (
                    <NativeSelectOption key={fed.id} value={fed.code ?? ""}>
                      {fed.displayName}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </form.AppField>
          <div className="grid gap-2 sm:grid-cols-3">
            <form.AppField name="periodEndMonth">
              {(field) => <field.TextField label={m.settings_card_end_month()} type="number" min={1} max={12} />}
            </form.AppField>
            <form.AppField name="periodEndDay">
              {(field) => <field.TextField label={m.settings_card_end_day()} type="number" min={1} max={31} />}
            </form.AppField>
            <form.AppField name="graceDays">
              {(field) => <field.TextField label={m.settings_card_grace_days()} type="number" min={0} max={90} />}
            </form.AppField>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <form.AppField name="isBase">
              {(field) => (
                <label htmlFor="ct-new-base" className="flex items-center gap-2">
                  <Checkbox id="ct-new-base" checked={field.state.value} onCheckedChange={field.handleChange} />
                  <span>{m.settings_card_is_base()}</span>
                </label>
              )}
            </form.AppField>
            <form.AppField name="requiresMedicalCert">
              {(field) => (
                <label htmlFor="ct-new-cert" className="flex items-center gap-2">
                  <Checkbox id="ct-new-cert" checked={field.state.value} onCheckedChange={field.handleChange} />
                  <span>{m.settings_card_requires_cert()}</span>
                </label>
              )}
            </form.AppField>
          </div>
          <form.AppForm>
            <form.SubmitButton className="justify-self-start">{m.settings_card_add()}</form.SubmitButton>
          </form.AppForm>
        </form>
      </CardContent>
    </Card>
  );
}
