import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { getLocale, isLocale, setLocale } from "@capp/i18n/runtime";
import { Alert, AlertDescription, AlertTitle } from "@capp/ui/components/alert";
import { FieldDescription, FieldGroup } from "@capp/ui/components/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@capp/ui/components/tabs";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { AuthCard } from "~/components/auth-card.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { pageTitle } from "~/lib/page-title.ts";
import { safeRedirect } from "~/lib/safe-redirect.ts";

const passwordSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

const magicLinkSchema = z.object({
  email: z.email(),
});

export const Route = createFileRoute("/auth/sign-in")({
  head: () => pageTitle(m.sign_in()),
  validateSearch: z.object({ redirect: z.string().optional() }),
  component: SignIn,
});

function SignIn() {
  const { redirect } = Route.useSearch();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [magicSent, setMagicSent] = useState(false);

  const magicForm = useAppForm({
    defaultValues: { email: "" },
    validators: { onChange: magicLinkSchema },
    onSubmit: async ({ value }) => {
      const callbackURL = safeRedirect(redirect, window.location.origin);
      const { error } = await authClient.signIn.magicLink({ email: value.email, callbackURL });
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.sign_in_failed() }));
        return;
      }
      setMagicSent(true);
    },
  });

  const passwordForm = useAppForm({
    defaultValues: { email: "", password: "" },
    validators: { onChange: passwordSchema },
    onSubmit: async ({ value }) => {
      const { data, error } = await authClient.signIn.email(value);
      if (error) {
        toast.error(translateDomainError(error, { fallback: m.sign_in_failed() }));
        return;
      }
      queryClient.clear();
      const target = safeRedirect(redirect, window.location.origin);
      const saved = "locale" in data.user ? data.user.locale : undefined;
      if (isLocale(saved) && saved !== getLocale()) {
        setLocale(saved, { reload: false });
        window.location.assign(target);
        return;
      }
      toast.success(m.sign_in_welcome());
      router.history.push(target);
    },
  });

  return (
    <AuthCard
      title={m.sign_in()}
      description={m.sign_in_description()}
      footer={
        <>
          {m.sign_in_new_here()} <Link to="/auth/sign-up">{m.create_account_cta()}</Link>
        </>
      }
    >
      <Tabs defaultValue="magic" className="grid gap-4">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="magic">{m.magic_link_tab()}</TabsTrigger>
          <TabsTrigger value="password">{m.password_tab()}</TabsTrigger>
        </TabsList>

        <TabsContent value="magic">
          {magicSent ? (
            <Alert>
              <AlertTitle>{m.magic_link_sent_title()}</AlertTitle>
              <AlertDescription>{m.magic_link_sent_description()}</AlertDescription>
            </Alert>
          ) : (
            <form onSubmit={submit(magicForm)} noValidate>
              <FieldGroup>
                <magicForm.AppField name="email">
                  {(field) => <field.TextField label={m.email_label()} type="email" autoComplete="email" autoFocus />}
                </magicForm.AppField>
                <magicForm.AppForm>
                  <magicForm.SubmitButton>{m.magic_link_send()}</magicForm.SubmitButton>
                </magicForm.AppForm>
              </FieldGroup>
            </form>
          )}
        </TabsContent>

        <TabsContent value="password">
          <form onSubmit={submit(passwordForm)} noValidate>
            <FieldGroup>
              <passwordForm.AppField name="email">
                {(field) => <field.TextField label={m.email_label()} type="email" autoComplete="email" />}
              </passwordForm.AppField>
              <passwordForm.AppField name="password">
                {(field) => (
                  <field.TextField label={m.password_label()} type="password" autoComplete="current-password" />
                )}
              </passwordForm.AppField>
              <passwordForm.AppForm>
                <passwordForm.SubmitButton>{m.sign_in()}</passwordForm.SubmitButton>
              </passwordForm.AppForm>
              <FieldDescription className="text-center">
                <Link to="/auth/reset-password">{m.forgot_password()}</Link>
              </FieldDescription>
            </FieldGroup>
          </form>
        </TabsContent>
      </Tabs>
    </AuthCard>
  );
}
