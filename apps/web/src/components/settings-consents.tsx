import { CONSENT_CHANNELS } from "@capp/api/schemas";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { Separator } from "@capp/ui/components/separator";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { showError } from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";

const purposeSchema = z.object({
  code: z.string().min(2).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(300),
  channel: z.enum(CONSENT_CHANNELS),
  showOnJoinForm: z.boolean(),
  showInPortal: z.boolean(),
});

export function ConsentPurposesCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.crm.listConsentPurposes.queryOptions({ input: { orgSlug } });
  const { data: purposes } = useQuery(options);
  const save = useMutation({
    mutationFn: (payload: Parameters<typeof client.crm.saveConsentPurpose>[0]) =>
      client.crm.saveConsentPurpose(payload),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });
  const form = useAppForm({
    defaultValues: {
      code: "",
      name: "",
      description: "",
      channel: "email" as (typeof CONSENT_CHANNELS)[number],
      showOnJoinForm: true,
      showInPortal: true,
    },
    validators: { onChange: purposeSchema },
    onSubmit: async ({ value, formApi }) => {
      try {
        await save.mutateAsync({
          orgSlug,
          ...value,
          description: value.description || null,
          sortOrder: (purposes?.length ?? 0) * 10 + 10,
          active: true,
        });
        formApi.reset();
      } catch {
        // The mutation already said why; what was typed stays, to be corrected.
      }
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.crm_consent_settings_title()}</h2>
        </CardTitle>
        <CardDescription>{m.crm_consent_settings_description()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ul className="grid gap-2">
          {(purposes ?? []).map((p) => (
            <li key={p.id}>
              <Item variant="outline">
                <ItemContent>
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    <span>{p.name}</span>
                    <code className="text-muted-foreground text-xs">{p.code}</code>
                    <Badge variant="outline">{p.channel}</Badge>
                    {!p.active && <Badge variant="secondary">{m.settings_inactive()}</Badge>}
                  </ItemTitle>
                  {p.description && <ItemDescription>{p.description}</ItemDescription>}
                </ItemContent>
                <ItemActions className="flex flex-wrap items-center gap-3 text-xs">
                  <label htmlFor={`cp-join-${p.id}`} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`cp-join-${p.id}`}
                      checked={p.showOnJoinForm}
                      onCheckedChange={(v) =>
                        save.mutate({
                          orgSlug,
                          id: p.id,
                          code: p.code,
                          name: p.name,
                          description: p.description,
                          channel: p.channel,
                          showOnJoinForm: Boolean(v),
                          showInPortal: p.showInPortal,
                          sortOrder: p.sortOrder,
                          active: p.active,
                        })
                      }
                    />
                    <span>{m.crm_purpose_show_join()}</span>
                  </label>
                  <label htmlFor={`cp-portal-${p.id}`} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`cp-portal-${p.id}`}
                      checked={p.showInPortal}
                      onCheckedChange={(v) =>
                        save.mutate({
                          orgSlug,
                          id: p.id,
                          code: p.code,
                          name: p.name,
                          description: p.description,
                          channel: p.channel,
                          showOnJoinForm: p.showOnJoinForm,
                          showInPortal: Boolean(v),
                          sortOrder: p.sortOrder,
                          active: p.active,
                        })
                      }
                    />
                    <span>{m.crm_purpose_show_portal()}</span>
                  </label>
                </ItemActions>
              </Item>
            </li>
          ))}
        </ul>

        <Separator />
        <form className="grid gap-3 sm:max-w-xl" onSubmit={submit(form)} noValidate>
          <div className="grid gap-2 sm:grid-cols-3">
            <form.AppField name="code">
              {(field) => (
                <field.TextField
                  label={m.crm_purpose_code()}
                  placeholder="regatta_alerts"
                  transform={(text) => text.toLowerCase().replace(/[^a-z0-9_]/g, "")}
                />
              )}
            </form.AppField>
            <form.AppField name="name">{(field) => <field.TextField label={m.crm_purpose_name()} />}</form.AppField>
            <form.AppField name="channel">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor="cp-channel">{m.crm_purpose_channel()}</FieldLabel>
                  <NativeSelect
                    id="cp-channel"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value as typeof field.state.value)}
                  >
                    <NativeSelectOption value="email">Email</NativeSelectOption>
                    <NativeSelectOption value="phone">Phone</NativeSelectOption>
                    <NativeSelectOption value="media">Media</NativeSelectOption>
                    <NativeSelectOption value="other">Other</NativeSelectOption>
                  </NativeSelect>
                </Field>
              )}
            </form.AppField>
          </div>
          <form.AppField name="description">
            {(field) => <field.TextField label={m.crm_purpose_description()} />}
          </form.AppField>
          <div className="flex flex-wrap gap-4 text-sm">
            <form.AppField name="showOnJoinForm">
              {(field) => (
                <label htmlFor="cp-new-join" className="flex items-center gap-2">
                  <Checkbox id="cp-new-join" checked={field.state.value} onCheckedChange={field.handleChange} />
                  <span>{m.crm_purpose_show_join()}</span>
                </label>
              )}
            </form.AppField>
            <form.AppField name="showInPortal">
              {(field) => (
                <label htmlFor="cp-new-portal" className="flex items-center gap-2">
                  <Checkbox id="cp-new-portal" checked={field.state.value} onCheckedChange={field.handleChange} />
                  <span>{m.crm_purpose_show_portal()}</span>
                </label>
              )}
            </form.AppField>
          </div>
          <form.AppForm>
            <form.SubmitButton className="justify-self-start">{m.crm_purpose_add()}</form.SubmitButton>
          </form.AppForm>
        </form>
      </CardContent>
    </Card>
  );
}
