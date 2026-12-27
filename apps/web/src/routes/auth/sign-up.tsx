import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { FieldGroup } from "@capp/ui/components/field";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { AuthCard } from "~/components/auth-card.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { pageTitle } from "~/lib/page-title.ts";

const schema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email(),
  password: z.string().min(8).max(128),
});

export const Route = createFileRoute("/auth/sign-up")({ head: () => pageTitle(m.sign_up_title()), component: SignUp });

function SignUp() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useAppForm({
    defaultValues: { name: "", email: "", password: "" },
    validators: { onChange: schema },
    onSubmit: async ({ value }) => {
      const { data, error } = await authClient.signUp.email(value);
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.sign_up_failed() }));
        return;
      }
      queryClient.clear();
      // No session token means the server requires email verification before the first sign-in.
      if (!data.token) return navigate({ to: "/auth/verify-email", search: { email: value.email } });
      toast.success(m.sign_up_success());
      await navigate({ to: "/" });
    },
  });

  return (
    <AuthCard
      title={m.sign_up_title()}
      description={m.sign_up_description()}
      footer={
        <>
          {m.sign_up_have_account()} <Link to="/auth/sign-in">{m.sign_in()}</Link>
        </>
      }
    >
      <form onSubmit={submit(form)} noValidate>
        <FieldGroup>
          <form.AppField name="name">
            {(field) => <field.TextField label={m.name_label()} autoComplete="name" autoFocus />}
          </form.AppField>
          <form.AppField name="email">
            {(field) => <field.TextField label={m.email_label()} type="email" autoComplete="email" />}
          </form.AppField>
          <form.AppField name="password">
            {(field) => <field.TextField label={m.password_label()} type="password" autoComplete="new-password" />}
          </form.AppField>
          <form.AppForm>
            <form.SubmitButton>{m.sign_up_submit()}</form.SubmitButton>
          </form.AppForm>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}
