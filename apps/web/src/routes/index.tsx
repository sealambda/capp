import { authClient } from "@capp/auth/client";
import { m } from "@capp/i18n/messages";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { BookOpenText, Building2, ShieldCheck } from "lucide-react";
import { AuthCard } from "~/components/auth-card.tsx";
import { CreateOrgForm } from "~/components/create-org-form.tsx";
import { LanguageSwitcher } from "~/components/language-switcher.tsx";
import { Logo } from "~/components/logo.tsx";
import { SourceLink } from "~/components/source-link.tsx";
import { fetchMe } from "~/lib/session.ts";

export const Route = createFileRoute("/")({
  // Signed-in users go straight to their first organization.
  beforeLoad: async ({ context }) => {
    const me = await fetchMe(context.queryClient);
    const organization = me?.organizations[0];
    if (organization) throw redirect({ to: "/org/$orgSlug", params: { orgSlug: organization.slug } });
    return { me };
  },
  component: Home,
});

// Message functions, called while rendering: a module-level string would be fixed in one language.
const features = [
  { icon: Building2, title: m.organizations, text: m.feature_organizations_text },
  { icon: ShieldCheck, title: m.feature_roles_title, text: m.feature_roles_text },
  { icon: BookOpenText, title: m.bk_title, text: m.feature_bookkeeping_text },
];

function Home() {
  const { me } = Route.useRouteContext();
  return me ? <Onboarding name={me.user.name} /> : <Landing />;
}

function Landing() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col px-6">
      <header className="flex items-center justify-between py-6">
        <Logo />
        <div className="flex items-center gap-1">
          <LanguageSwitcher />
          <Link to="/auth/sign-in" className={buttonVariants({ variant: "ghost" })}>
            {m.sign_in()}
          </Link>
        </div>
      </header>
      <main className="grid flex-1 content-center gap-16 py-16">
        <div className="grid max-w-2xl gap-6">
          <h1 className="text-balance font-semibold text-4xl tracking-tight md:text-6xl">{m.landing_title()}</h1>
          <p className="text-balance text-lg text-muted-foreground">{m.landing_description()}</p>
          <div className="flex flex-wrap gap-3">
            <Link to="/auth/sign-up" className={buttonVariants({ size: "lg" })}>
              {m.create_account_cta()}
            </Link>
            <Link to="/auth/sign-in" className={buttonVariants({ size: "lg", variant: "outline" })}>
              {m.sign_in()}
            </Link>
          </div>
        </div>
        <ul className="grid gap-8 border-t pt-10 md:grid-cols-3">
          {features.map(({ icon: Icon, title, text }) => (
            <li key={title()} className="grid gap-2">
              <Icon className="size-5 text-primary" aria-hidden />
              <h2 className="font-medium">{title()}</h2>
              <p className="text-muted-foreground text-sm">{text()}</p>
            </li>
          ))}
        </ul>
      </main>
      <footer className="flex justify-center py-6">
        <SourceLink />
      </footer>
    </div>
  );
}

function Onboarding({ name }: { name: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  async function signOut() {
    await authClient.signOut();
    queryClient.clear();
    await router.invalidate();
  }
  return (
    <AuthCard
      title={m.onboarding_title()}
      description={m.onboarding_description({ name })}
      footer={
        <Button variant="link" className="h-auto p-0 text-muted-foreground" onClick={() => void signOut()}>
          {m.sign_out()}
        </Button>
      }
    >
      <CreateOrgForm />
    </AuthCard>
  );
}
