import { m } from "@capp/i18n/messages";
import { createFileRoute, Link, Outlet, useLocation } from "@tanstack/react-router";
import { PageHeader, RouteError } from "~/components/bookkeeping.tsx";
import { LinkTabs } from "~/components/directory.tsx";
import { isOfficer } from "~/lib/areas.ts";
import { pageTitle } from "~/lib/page-title.ts";

// What is set once and rarely changes, a tab per subject. Prices are among them: they are changed
// once a year, and every form that needs one offers it by itself.

export const Route = createFileRoute("/org/$orgSlug/settings")({
  head: () => pageTitle(m.settings_title()),
  errorComponent: RouteError,
  component: SettingsLayout,
});

/** `[path after /settings, route, label, officers only]`. */
const TABS = [
  ["", "/org/$orgSlug/settings", m.settings_general, false],
  ["/cards", "/org/$orgSlug/settings/cards", m.settings_cards_title, true],
  ["/prices", "/org/$orgSlug/settings/prices", m.bk_prices, false],
  ["/join", "/org/$orgSlug/settings/join", m.settings_tab_join, true],
  ["/access", "/org/$orgSlug/settings/access", m.settings_tab_access, false],
] as const;

function SettingsLayout() {
  const { orgSlug } = Route.useParams();
  const { organization } = Route.useRouteContext();
  const base = `/org/${orgSlug}/settings`;
  const path = useLocation({ select: (location) => location.pathname.slice(base.length).replace(/\/$/, "") });
  return (
    <>
      <PageHeader title={m.settings_title()} description={m.settings_description({ name: organization.name })} />
      <LinkTabs
        label={m.settings_title()}
        value={path || "/"}
        tabs={TABS.filter(([, , , officersOnly]) => !officersOnly || isOfficer(organization.role)).map(
          ([suffix, to, label]) => [suffix || "/", label(), <Link key={to} to={to} params={{ orgSlug }} />] as const,
        )}
      >
        <Outlet />
      </LinkTabs>
    </>
  );
}
