import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Separator } from "@capp/ui/components/separator";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { showError } from "~/components/bookkeeping.tsx";
import { client, orpc } from "~/lib/orpc.ts";

export function CardTypesCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.listCardTypes.queryOptions({ input: { orgSlug, activeOnly: false } });
  const { data: cardTypes } = useQuery(options);
  const { data: pickers } = useQuery(orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }));
  const federations = pickers?.federations.filter((f) => Boolean(f.code)) ?? [];

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [federationPartyCode, setFederationPartyCode] = useState("");
  const [periodEndMonth, setPeriodEndMonth] = useState(12);
  const [periodEndDay, setPeriodEndDay] = useState(31);
  const [graceDays, setGraceDays] = useState(0);
  const [isBase, setIsBase] = useState(false);
  const [requiresMedicalCert, setRequiresMedicalCert] = useState(false);

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: options.queryKey }),
      queryClient.invalidateQueries({ queryKey: orpc.bookkeeping.getPickers.key() }),
    ]);

  const createMut = useMutation({
    mutationFn: () =>
      client.memberships.createCardType({
        orgSlug,
        code: code.trim().toUpperCase(),
        name: name.trim(),
        description: description.trim() || null,
        isBase,
        requiresMedicalCert,
        federationPartyCode: federationPartyCode || null,
        periodEndMonth,
        periodEndDay,
        graceDays,
        sortOrder: (cardTypes?.length ?? 0) * 10,
        active: true,
      }),
    onError: showError,
    onSuccess: async () => {
      setCode("");
      setName("");
      setDescription("");
      setFederationPartyCode("");
      setIsBase(false);
      setRequiresMedicalCert(false);
      await invalidate();
      toast.success(m.dir_saved());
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
        <div className="grid gap-3 sm:max-w-xl">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="ct-code">{m.settings_card_code()}</FieldLabel>
              <Input
                id="ct-code"
                placeholder="CSEN"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="ct-name">{m.settings_card_name()}</FieldLabel>
              <Input id="ct-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="ct-desc">{m.settings_card_description()}</FieldLabel>
            <Input id="ct-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="grid gap-2 sm:grid-cols-4">
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor="ct-fed">{m.settings_card_federation()}</FieldLabel>
              <NativeSelect
                id="ct-fed"
                className="w-full"
                value={federationPartyCode}
                onChange={(e) => setFederationPartyCode(e.target.value)}
              >
                <NativeSelectOption value="">{m.settings_card_federation_none()}</NativeSelectOption>
                {federations.map((fed) => (
                  <NativeSelectOption key={fed.id} value={fed.code ?? ""}>
                    {fed.displayName}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="ct-month">{m.settings_card_end_month()}</FieldLabel>
              <Input
                id="ct-month"
                type="number"
                min={1}
                max={12}
                value={periodEndMonth}
                onChange={(e) => setPeriodEndMonth(Number(e.target.value) || 12)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="ct-day">{m.settings_card_end_day()}</FieldLabel>
              <Input
                id="ct-day"
                type="number"
                min={1}
                max={31}
                value={periodEndDay}
                onChange={(e) => setPeriodEndDay(Number(e.target.value) || 31)}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <Field className="w-36">
              <FieldLabel htmlFor="ct-grace">{m.settings_card_grace_days()}</FieldLabel>
              <Input
                id="ct-grace"
                type="number"
                min={0}
                max={90}
                value={graceDays}
                onChange={(e) => setGraceDays(Number(e.target.value) || 0)}
              />
            </Field>
            <label htmlFor="ct-new-base" className="mt-5 flex items-center gap-2">
              <Checkbox id="ct-new-base" checked={isBase} onCheckedChange={(v) => setIsBase(Boolean(v))} />
              <span>{m.settings_card_is_base()}</span>
            </label>
            <label htmlFor="ct-new-cert" className="mt-5 flex items-center gap-2">
              <Checkbox
                id="ct-new-cert"
                checked={requiresMedicalCert}
                onCheckedChange={(v) => setRequiresMedicalCert(Boolean(v))}
              />
              <span>{m.settings_card_requires_cert()}</span>
            </label>
          </div>
          <Button
            className="justify-self-start"
            disabled={!code.trim() || !name.trim() || createMut.isPending}
            onClick={() => void createMut.mutate()}
          >
            {m.settings_card_add()}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
