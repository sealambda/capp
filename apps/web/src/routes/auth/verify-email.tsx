import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { AuthCard } from "~/components/auth-card.tsx";
import { pageTitle } from "~/lib/page-title.ts";

export const Route = createFileRoute("/auth/verify-email")({
  head: () => pageTitle(m.verify_title()),
  validateSearch: z.object({ email: z.string().optional() }),
  component: VerifyEmail,
});

function VerifyEmail() {
  const { email } = Route.useSearch();
  async function resend() {
    if (!email) return;
    const { error } = await authClient.sendVerificationEmail({ email, callbackURL: "/" });
    if (error) toast.error(translateDomainError(error, { fallback: m.verify_send_failed() }));
    else toast.success(m.verify_sent());
  }
  return (
    <AuthCard
      title={m.verify_title()}
      description={email ? m.verify_description_to({ email }) : m.verify_description()}
      footer={<Link to="/auth/sign-in">{m.back_to_sign_in()}</Link>}
    >
      <Button variant="outline" className="w-full" disabled={!email} onClick={() => void resend()}>
        {m.verify_resend()}
      </Button>
    </AuthCard>
  );
}
