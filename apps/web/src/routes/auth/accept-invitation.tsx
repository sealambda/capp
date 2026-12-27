import { authClient } from "@capp/auth/client";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { AuthCard } from "~/components/auth-card.tsx";
import { pageTitle } from "~/lib/page-title.ts";
import { fetchMe, requireMe } from "~/lib/session.ts";

// Target of the link in invitation emails. Signed-out visitors sign in first, then come back.
export const Route = createFileRoute("/auth/accept-invitation")({
  head: () => pageTitle(m.invitation_title()),
  validateSearch: z.object({ id: z.string().min(1) }),
  beforeLoad: ({ context, location }) => requireMe(context.queryClient, location.href),
  component: AcceptInvitation,
});

function AcceptInvitation() {
  const { id } = Route.useSearch();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  async function accept() {
    const { data, error } = await authClient.organization.acceptInvitation({ invitationId: id });
    if (error) {
      toast.error(translateDomainError(error, { fallback: m.invitation_invalid() }));
      return;
    }
    queryClient.clear();
    const me = await fetchMe(queryClient);
    const joined = me?.organizations.find((organization) => organization.id === data.invitation.organizationId);
    toast.success(m.invitation_accepted());
    if (joined) await navigate({ to: "/org/$orgSlug", params: { orgSlug: joined.slug } });
    else await navigate({ to: "/" });
  }
  return (
    <AuthCard title={m.invitation_title()} description={m.invitation_description()}>
      <Button className="w-full" onClick={() => void accept()}>
        {m.invitation_accept()}
      </Button>
    </AuthCard>
  );
}
