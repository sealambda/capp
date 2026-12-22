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
import { useState } from "react";
import { toast } from "sonner";
import { showError } from "~/components/bookkeeping.tsx";
import { client, orpc } from "~/lib/orpc.ts";

export function ConsentPurposesCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.crm.listConsentPurposes.queryOptions({ input: { orgSlug, activeOnly: false } });
  const { data: purposes } = useQuery(options);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [channel, setChannel] = useState<"email" | "phone" | "media" | "other">("email");
  const [showOnJoinForm, setShowOnJoinForm] = useState(true);
  const [showInPortal, setShowInPortal] = useState(true);

  const save = useMutation({
    mutationFn: (payload: Parameters<typeof client.crm.saveConsentPurpose>[0]) =>
      client.crm.saveConsentPurpose(payload),
    onError: showError,
    onSuccess: async () => {
      setCode("");
      setName("");
      setDescription("");
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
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
        <div className="grid gap-3 sm:max-w-xl">
          <div className="grid gap-2 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="cp-code">{m.crm_purpose_code()}</FieldLabel>
              <Input
                id="cp-code"
                placeholder="regatta_alerts"
                value={code}
                onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="cp-name">{m.crm_purpose_name()}</FieldLabel>
              <Input id="cp-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cp-channel">{m.crm_purpose_channel()}</FieldLabel>
              <NativeSelect
                id="cp-channel"
                value={channel}
                onChange={(e) => setChannel(e.target.value as "email" | "phone" | "media" | "other")}
              >
                <NativeSelectOption value="email">Email</NativeSelectOption>
                <NativeSelectOption value="phone">Phone</NativeSelectOption>
                <NativeSelectOption value="media">Media</NativeSelectOption>
                <NativeSelectOption value="other">Other</NativeSelectOption>
              </NativeSelect>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="cp-desc">{m.crm_purpose_description()}</FieldLabel>
            <Input id="cp-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-4 text-sm">
            <label htmlFor="cp-new-join" className="flex items-center gap-2">
              <Checkbox
                id="cp-new-join"
                checked={showOnJoinForm}
                onCheckedChange={(v) => setShowOnJoinForm(Boolean(v))}
              />
              <span>{m.crm_purpose_show_join()}</span>
            </label>
            <label htmlFor="cp-new-portal" className="flex items-center gap-2">
              <Checkbox
                id="cp-new-portal"
                checked={showInPortal}
                onCheckedChange={(v) => setShowInPortal(Boolean(v))}
              />
              <span>{m.crm_purpose_show_portal()}</span>
            </label>
          </div>
          <Button
            className="justify-self-start"
            disabled={code.length < 2 || !name.trim() || save.isPending}
            onClick={() =>
              void save.mutate({
                orgSlug,
                code,
                name,
                description: description || null,
                channel,
                showOnJoinForm,
                showInPortal,
                sortOrder: (purposes?.length ?? 0) * 10 + 10,
                active: true,
              })
            }
          >
            {m.crm_purpose_add()}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
