import { createFileRoute } from "@tanstack/react-router";
import { CardTypesCard } from "~/components/settings-card-types.tsx";
import { officersOnly } from "~/lib/areas.ts";

export const Route = createFileRoute("/org/$orgSlug/settings/cards")({
  beforeLoad: officersOnly,
  component: () => <CardTypesCard orgSlug={Route.useParams().orgSlug} />,
});
