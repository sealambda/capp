import { API_KEY_SCOPES } from "@capp/core";
import { m } from "@capp/i18n/messages";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Checkbox } from "@capp/ui/components/checkbox";
import { Field, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { showError } from "~/components/bookkeeping.tsx";
import { client, orpc } from "~/lib/orpc.ts";

export function ApiKeysCard({ orgSlug }: { orgSlug: string }) {
  const queryClient = useQueryClient();
  const options = orpc.memberships.listApiKeys.queryOptions({ input: { orgSlug } });
  const { data: keys } = useQuery(options);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["membership:request:create", "bk:prices:read"]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      client.memberships.createApiKey({
        orgSlug,
        name: name.trim(),
        scopes: scopes as ("membership:request:create" | "bk:prices:read")[],
      }),
    onError: showError,
    onSuccess: async (result) => {
      setCreatedToken(result.token);
      setName("");
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
    },
  });

  const revokeMut = useMutation({
    mutationFn: (keyId: string) => client.memberships.revokeApiKey({ orgSlug, keyId }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      toast.success(m.dir_saved());
    },
  });

  const toggleScope = (scope: string) => {
    setScopes((current) => (current.includes(scope) ? current.filter((s) => s !== scope) : [...current, scope]));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.settings_api_keys_title()}</h2>
        </CardTitle>
        <CardDescription>{m.settings_api_keys_description()}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {createdToken && (
          <Alert>
            <AlertTitle>{m.settings_api_key_copy_once()}</AlertTitle>
            <AlertDescription className="mt-2 flex flex-wrap items-center gap-2">
              <code className="break-all rounded bg-muted px-2 py-1 text-xs">{createdToken}</code>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(createdToken);
                  toast.success(m.copied());
                }}
              >
                <Copy aria-hidden /> {m.settings_api_key_copy()}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 rounded-lg border p-3 sm:max-w-md">
          <Field>
            <FieldLabel htmlFor="api-key-name">{m.settings_api_key_name()}</FieldLabel>
            <Input
              id="api-key-name"
              placeholder="example.com worker"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className="grid gap-2">
            {API_KEY_SCOPES.map((scope) => (
              <label key={scope} htmlFor={`api-scope-${scope}`} className="flex items-center gap-2 text-sm">
                <Checkbox
                  id={`api-scope-${scope}`}
                  checked={scopes.includes(scope)}
                  onCheckedChange={() => toggleScope(scope)}
                />
                <span className="font-mono text-xs">{scope}</span>
              </label>
            ))}
          </div>
          <Button
            className="justify-self-start"
            disabled={name.trim().length < 2 || scopes.length === 0 || createMut.isPending}
            onClick={() => void createMut.mutate()}
          >
            {m.settings_api_key_create()}
          </Button>
        </div>

        {keys && keys.length > 0 && (
          <ul className="grid gap-2">
            {keys.map((key) => (
              <li key={key.id}>
                <Item variant="outline">
                  <ItemContent>
                    <ItemTitle className="flex flex-wrap items-center gap-2">
                      <span>{key.name}</span>
                      <code className="text-muted-foreground text-xs">{key.keyPrefix}...</code>
                      {key.revokedAt && <Badge variant="outline">{m.settings_api_key_revoked()}</Badge>}
                    </ItemTitle>
                    <ItemDescription className="flex flex-wrap gap-1">
                      {key.scopes.map((scope) => (
                        <Badge key={scope} variant="secondary" className="font-mono text-xs">
                          {scope}
                        </Badge>
                      ))}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {!key.revokedAt && (
                      <Button variant="ghost" size="sm" onClick={() => void revokeMut.mutate(key.id)}>
                        <Trash2 aria-hidden /> {m.settings_api_key_revoke()}
                      </Button>
                    )}
                  </ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
