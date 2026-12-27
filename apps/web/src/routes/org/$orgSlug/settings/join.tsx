import { createFileRoute } from "@tanstack/react-router";
import { PublicJoinLinkCard } from "~/components/settings-club.tsx";
import { ConsentPurposesCard } from "~/components/settings-consents.tsx";
import { officersOnly } from "~/lib/areas.ts";

export const Route = createFileRoute("/org/$orgSlug/settings/join")({
  beforeLoad: officersOnly,
  component: JoinSettings,
});

function JoinSettings() {
  const { orgSlug } = Route.useParams();
  return (
    <>
      <PublicJoinLinkCard orgSlug={orgSlug} />
      <ConsentPurposesCard orgSlug={orgSlug} />
    </>
  );
}
