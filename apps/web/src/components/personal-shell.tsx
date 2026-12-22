import { m } from "@capp/i18n/messages";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@capp/ui/components/dropdown-menu";
import { Link, useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";
import { hasOffice } from "~/lib/areas.ts";
import { AccountMenuItems, Initial, OrgMenuItems, type ShellProps } from "./app-shell.tsx";
import { Choice } from "./bookkeeping.tsx";
import { LinkTabs } from "./directory.tsx";

// The personal area's frame: the club's name, the account, and the few pages about oneself as tabs.
// No drawer: on a phone everything there is to reach is on the screen.

export function PersonalShell({ user, organizations, current, children }: ShellProps & { children: ReactNode }) {
  const params = { orgSlug: current.slug };
  const matchRoute = useMatchRoute();
  // Whose area is open, kept while moving between its pages.
  const { person } = useSearch({ strict: false });
  const navigate = useNavigate();
  const openPerson = current.people.find(({ id }) => id === person) ?? current.people[0];
  // An instructor's forms sit in this frame too, and are nobody's personal page.
  const inPersonal = matchRoute({ to: "/org/$orgSlug/me", params, fuzzy: true });
  const search = person ? { person } : {};
  const tabs = [
    ["/org/$orgSlug/me", m.me_home()],
    ...(current.modules.capabilities.includes("courses")
      ? [["/org/$orgSlug/me/courses", m.portal_tab_courses()] as const]
      : []),
    ["/org/$orgSlug/me/profile", m.portal_tab_profile()],
  ] as const;
  // A page under none of the tabs (a form, the payments) lights none: "Home" is the way back.
  const open = tabs.find(([to]) => matchRoute({ to, params }))?.[0] ?? "";

  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b print:hidden">
        <div className="mx-auto flex h-12 w-full max-w-3xl items-center justify-between gap-2 px-4 lg:px-6">
          {organizations.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={m.org_switcher_label({ name: current.name })}
                render={<Button variant="ghost" className="min-w-0" />}
              >
                <span className="truncate">{current.name}</span>
                <ChevronsUpDown aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="min-w-56" align="start">
                <OrgMenuItems organizations={organizations} current={current} />
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span className="truncate font-medium text-sm">{current.name}</span>
          )}
          <div className="flex shrink-0 items-center gap-2">
            {hasOffice(current.role) && (
              <Link to="/org/$orgSlug" params={params} className={buttonVariants({ variant: "outline" })}>
                {m.nav_office()}
              </Link>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={m.account_menu()}
                render={<Button variant="ghost" size="icon" className="rounded-full" />}
              >
                <Initial name={user.name} />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="min-w-56" align="end">
                <AccountMenuItems user={user} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <main className="@container/main mx-auto w-full max-w-3xl px-4 py-4 md:py-6 lg:px-6">
        {inPersonal && current.people.length > 1 && (
          <div className="mb-4 print:hidden">
            <Choice
              label={m.me_person()}
              options={current.people.map(({ id, displayName, self }) => ({
                value: id,
                label: displayName,
                ...(self && { hint: m.me_person_self() }),
              }))}
              value={openPerson?.id}
              // The same page, about somebody else.
              onChange={(id) => void navigate({ to: ".", search: { person: id } })}
            />
          </div>
        )}
        <LinkTabs
          label={m.nav_personal()}
          value={open}
          // A login nobody is linked to yet has nothing to show beyond its home.
          tabs={(current.people.length > 0 ? tabs : tabs.slice(0, 1)).map(
            ([to, label]) => [to, label, <Link key={to} to={to} params={params} search={search} />] as const,
          )}
        >
          {children}
        </LinkTabs>
      </main>
    </div>
  );
}
