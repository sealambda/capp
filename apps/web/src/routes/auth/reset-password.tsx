import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { FieldGroup } from "@capp/ui/components/field";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { AuthCard } from "~/components/auth-card.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { pageTitle } from "~/lib/page-title.ts";

// Without a token: request a reset link. With the token from that link: choose a new password.
export const Route = createFileRoute("/auth/reset-password")({
  head: () => pageTitle(m.reset_title()),
  validateSearch: z.object({ token: z.string().optional() }),
  component: ResetPassword,
});

const BackToSignIn = () => <Link to="/auth/sign-in">{m.back_to_sign_in()}</Link>;

function ResetPassword() {
  const { token } = Route.useSearch();
  return token ? <ChoosePassword token={token} /> : <RequestLink />;
}

function RequestLink() {
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: { onChange: z.object({ email: z.email() }) },
    onSubmit: async ({ value }) => {
      await authClient.requestPasswordReset({ email: value.email, redirectTo: "/auth/reset-password" });
      // Same message whether or not the account exists, so the form cannot be used to probe emails.
      toast.success(m.reset_requested());
    },
  });
  return (
    <AuthCard title={m.reset_title()} description={m.reset_description()} footer={<BackToSignIn />}>
      <form onSubmit={submit(form)} noValidate>
        <FieldGroup>
          <form.AppField name="email">
            {(field) => <field.TextField label={m.email_label()} type="email" autoComplete="email" autoFocus />}
          </form.AppField>
          <form.AppForm>
            <form.SubmitButton>{m.reset_submit()}</form.SubmitButton>
          </form.AppForm>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}

function ChoosePassword({ token }: { token: string }) {
  const navigate = useNavigate();
  const form = useAppForm({
    defaultValues: { password: "" },
    validators: { onChange: z.object({ password: z.string().min(8).max(128) }) },
    onSubmit: async ({ value }) => {
      const { error } = await authClient.resetPassword({ newPassword: value.password, token });
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.reset_link_invalid() }));
        return;
      }
      toast.success(m.reset_success());
      await navigate({ to: "/auth/sign-in" });
    },
  });
  return (
    <AuthCard
      title={m.reset_choose_title()}
      description={m.validation_min_length({ min: 8 })}
      footer={<BackToSignIn />}
    >
      <form onSubmit={submit(form)} noValidate>
        <FieldGroup>
          <form.AppField name="password">
            {(field) => (
              <field.TextField label={m.new_password_label()} type="password" autoComplete="new-password" autoFocus />
            )}
          </form.AppField>
          <form.AppForm>
            <form.SubmitButton>{m.reset_choose_submit()}</form.SubmitButton>
          </form.AppForm>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}
