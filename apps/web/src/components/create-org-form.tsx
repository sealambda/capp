import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { FieldGroup } from "@capp/ui/components/field";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { orpc } from "~/lib/orpc.ts";
import { submit, useAppForm } from "./form.tsx";

const schema = z.object({
  name: z.string().trim().min(2).max(60),
  slug: z
    .string()
    .min(2)
    .max(40)
    // A function: the message is looked up when validation runs, in that request's or browser's locale.
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: () => m.org_slug_invalid() }),
});

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function CreateOrgForm({ onCreated }: { onCreated?: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useAppForm({
    defaultValues: { name: "", slug: "" },
    validators: { onChange: schema },
    onSubmit: async ({ value }) => {
      const { data, error } = await authClient.organization.create(value);
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.org_create_failed() }));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: orpc.me.key() });
      onCreated?.();
      toast.success(m.org_ready({ name: data.name }));
      await navigate({ to: "/org/$orgSlug/bookkeeping", params: { orgSlug: data.slug } });
    },
  });

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField
          name="name"
          listeners={{
            // Suggest a URL from the name until the user edits the URL themselves.
            onChange: ({ value }) => {
              if (!form.getFieldMeta("slug")?.isDirty)
                form.setFieldValue("slug", slugify(value), { dontUpdateMeta: true });
            },
          }}
        >
          {(field) => <field.TextField label={m.org_name_label()} placeholder="Acme Inc." autoFocus />}
        </form.AppField>
        <form.AppField name="slug">
          {(field) => <field.TextField label={m.org_url_label()} placeholder="acme" />}
        </form.AppField>
        <form.AppForm>
          <form.SubmitButton>{m.org_create()}</form.SubmitButton>
        </form.AppForm>
      </FieldGroup>
    </form>
  );
}
