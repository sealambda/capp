import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@capp/ui/components/dialog";
import { FieldGroup } from "@capp/ui/components/field";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { orpc } from "~/lib/orpc.ts";
import { submit, useAppForm } from "./form.tsx";

export function DeleteOrganizationCard({ organization }: { organization: { id: string; name: string } }) {
  const { id: organizationId, name } = organization;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useAppForm({
    defaultValues: { name: "" },
    validators: {
      onChange: z.object({
        name: z
          .string()
          .trim()
          .refine((value) => value === name.trim(), { error: () => m.org_delete_mismatch({ name }) }),
      }),
    },
    onSubmit: async () => {
      const { error } = await authClient.organization.delete({ organizationId });
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.org_delete_failed() }));
        return;
      }
      // Home sends people to their first organization: it must not find this one in the cache.
      queryClient.removeQueries({ queryKey: orpc.me.key() });
      await navigate({ to: "/" });
      toast.success(m.org_deleted({ name }));
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.org_delete()}</h2>
        </CardTitle>
        <CardDescription>{m.org_delete_description()}</CardDescription>
      </CardHeader>
      <CardContent>
        <Dialog onOpenChange={(open) => !open && form.reset()}>
          <DialogTrigger render={<Button variant="destructive" />}>{m.org_delete()}</DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{m.org_delete_title({ name })}</DialogTitle>
              <DialogDescription>{m.org_delete_warning()}</DialogDescription>
            </DialogHeader>
            <form onSubmit={submit(form)} noValidate>
              <FieldGroup>
                <form.AppField name="name">
                  {(field) => (
                    <field.TextField label={m.org_delete_confirm_label({ name })} autoComplete="off" autoFocus />
                  )}
                </form.AppField>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
                  <form.AppForm>
                    <form.SubmitButton variant="destructive">{m.org_delete()}</form.SubmitButton>
                  </form.AppForm>
                </DialogFooter>
              </FieldGroup>
            </form>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
