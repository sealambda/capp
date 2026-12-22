import { authClient } from "@capp/auth/client";
import { m } from "@capp/i18n/messages";
import { Avatar, AvatarFallback } from "@capp/ui/components/avatar";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@capp/ui/components/breadcrumb";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@capp/ui/components/dropdown-menu";
import { Separator } from "@capp/ui/components/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@capp/ui/components/sidebar";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
  BookOpenText,
  Check,
  ChevronsUpDown,
  CodeXml,
  Contact,
  EllipsisVertical,
  GraduationCap,
  LogOut,
  Plus,
  Sailboat,
  Settings,
  Tags,
  UserCheck,
  UserRound,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { CreateOrgForm } from "./create-org-form.tsx";
import { roleLabel } from "./directory.tsx";
import { LanguageMenuItems } from "./language-switcher.tsx";
import { SOURCE_URL } from "./source-link.tsx";

// The office's frame is shadcn's dashboard-01 block: an inset sidebar (organization switcher,
// sections, account menu) that becomes a drawer on a phone, and a header with the way back to the
// section. The personal area's is a header and a few tabs: `personal-shell.tsx`.

type Organization = {
  id: string;
  name: string;
  slug: string;
  role: string;
  people: { id: string; displayName: string; self: boolean }[];
  modules: { capabilities: ("fleet" | "courses")[] };
};
export type ShellProps = {
  user: { name: string; email: string };
  organizations: Organization[];
  current: Organization;
};

const SECTIONS = [
  {
    to: "/org/$orgSlug/bookkeeping",
    icon: BookOpenText,
    title: m.bk_title,
    // The two places of bookkeeping that are not forms. Who sees each mirrors the pages' own guards.
    sub: [
      { to: "/org/$orgSlug/bookkeeping/inbox", title: m.bk_inbox, roles: ["owner", "admin"] },
      { to: "/org/$orgSlug/bookkeeping/books", title: m.books_title, roles: ["owner", "auditor"] },
    ],
  },
  { to: "/org/$orgSlug/memberships", icon: UserCheck, title: m.nav_memberships, officersOnly: true as const },
  { to: "/org/$orgSlug/directory", icon: Contact, title: m.dir_title },
  { to: "/org/$orgSlug/fleet", icon: Sailboat, title: m.flt_title, capability: "fleet" as const },
  { to: "/org/$orgSlug/courses", icon: GraduationCap, title: m.crs_title, capability: "courses" as const },
  { to: "/org/$orgSlug/prices", icon: Tags, title: m.bk_prices },
  { to: "/org/$orgSlug/settings", icon: Settings, title: m.settings_title },
] as const;

type Section = (typeof SECTIONS)[number];

/** The sections visible to this caller's role and active modules. */
const visibleSections = (org: Organization): readonly Section[] => {
  const officer = org.role === "owner" || org.role === "admin";
  return SECTIONS.filter((section) => {
    if ("officersOnly" in section) return officer;
    if ("capability" in section) return org.modules.capabilities.includes(section.capability);
    return true;
  });
};

export function Initial({ name, className }: { name: string; className?: string }) {
  return (
    <Avatar className={className} aria-hidden>
      <AvatarFallback className="rounded-[inherit]">{name.slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}

/** The organizations to go to, the open one ticked: what a switcher's menu holds, in either area. */
export function OrgMenuItems({ organizations, current }: Pick<ShellProps, "organizations" | "current">) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{m.organizations()}</DropdownMenuLabel>
      {organizations.map((organization) => (
        <DropdownMenuItem
          key={organization.id}
          className="gap-2 p-2"
          // The organization's own index knows which area this person starts in.
          render={<Link to="/org/$orgSlug" params={{ orgSlug: organization.slug }} />}
        >
          <Initial name={organization.name} className="size-6 rounded-md" />
          <span className="flex-1 truncate">{organization.name}</span>
          {organization.id === current.id && <Check aria-label={m.org_current()} />}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  );
}

function OrgSwitcher({ organizations, current }: Pick<ShellProps, "organizations" | "current">) {
  const { isMobile } = useSidebar();
  const [creating, setCreating] = useState(false);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={m.org_switcher_label({ name: current.name })}
            render={
              <SidebarMenuButton
                size="lg"
                className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
              />
            }
          >
            <Initial name={current.name} className="rounded-lg" />
            <div className="grid flex-1 text-start text-sm leading-tight">
              <span className="truncate font-medium">{current.name}</span>
              <span className="truncate text-xs">{roleLabel(current.role)}</span>
            </div>
            <ChevronsUpDown className="ms-auto" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            <OrgMenuItems organizations={organizations} current={current} />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2 p-2" onClick={() => setCreating(true)}>
              <Plus aria-hidden /> {m.org_create()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={creating} onOpenChange={setCreating}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{m.org_create()}</DialogTitle>
              <DialogDescription>{m.org_create_description()}</DialogDescription>
            </DialogHeader>
            <CreateOrgForm onCreated={() => setCreating(false)} />
          </DialogContent>
        </Dialog>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function Identity({ user }: Pick<ShellProps, "user">) {
  return (
    <>
      <Initial name={user.name} />
      <div className="grid flex-1 text-start text-sm leading-tight">
        <span className="truncate font-medium">{user.name}</span>
        <span className="truncate text-muted-foreground text-xs">{user.email}</span>
      </div>
    </>
  );
}

/** What the account menu holds, in either area; `children` is the way to the other one. */
export function AccountMenuItems({ user, children }: Pick<ShellProps, "user"> & { children?: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  async function signOut() {
    await authClient.signOut();
    queryClient.clear();
    await navigate({ to: "/" });
  }
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="p-0 font-normal">
          <div className="flex items-center gap-2 px-1 py-1.5 text-foreground">
            <Identity user={user} />
          </div>
        </DropdownMenuLabel>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      {children && (
        <>
          {children}
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuGroup>
        <DropdownMenuLabel>{m.language()}</DropdownMenuLabel>
        <LanguageMenuItems persist />
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem render={<a href={SOURCE_URL} target="_blank" rel="noreferrer" />}>
        <CodeXml aria-hidden /> {m.source_code()}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => void signOut()}>
        <LogOut aria-hidden /> {m.sign_out()}
      </DropdownMenuItem>
    </>
  );
}

function UserMenu({ user, current }: Pick<ShellProps, "user" | "current">) {
  const { isMobile } = useSidebar();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={m.account_menu()}
            render={<SidebarMenuButton size="lg" className="aria-expanded:bg-muted" />}
          >
            <Identity user={user} />
            <EllipsisVertical className="ms-auto" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
            <AccountMenuItems user={user}>
              {current.people.length > 0 && (
                <DropdownMenuItem render={<Link to="/org/$orgSlug/me" params={{ orgSlug: current.slug }} />}>
                  <UserRound aria-hidden /> {m.nav_personal()}
                </DropdownMenuItem>
              )}
            </AccountMenuItems>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function Sections({
  orgSlug,
  role,
  sections,
  active,
}: {
  orgSlug: string;
  role: string;
  sections: readonly Section[];
  active: Section | undefined;
}) {
  const { setOpenMobile } = useSidebar();
  const matchRoute = useMatchRoute();
  return (
    <SidebarGroup>
      <SidebarGroupContent>
        <nav aria-label={m.nav_label()}>
          <SidebarMenu>
            {sections.map((section) => (
              <SidebarMenuItem key={section.to}>
                <SidebarMenuButton
                  isActive={section === active}
                  // On a phone the sidebar is a drawer: going somewhere closes it.
                  render={<Link to={section.to} params={{ orgSlug }} onClick={() => setOpenMobile(false)} />}
                >
                  <section.icon aria-hidden />
                  <span>{section.title()}</span>
                </SidebarMenuButton>
                {"sub" in section && (
                  <SidebarMenuSub>
                    {section.sub
                      .filter((item) => (item.roles as readonly string[]).includes(role))
                      .map((item) => (
                        <SidebarMenuSubItem key={item.to}>
                          <SidebarMenuSubButton
                            isActive={Boolean(matchRoute({ to: item.to, params: { orgSlug }, fuzzy: true }))}
                            render={<Link to={item.to} params={{ orgSlug }} onClick={() => setOpenMobile(false)} />}
                          >
                            <span>{item.title()}</span>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      ))}
                  </SidebarMenuSub>
                )}
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </nav>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function AppShell({ children, ...props }: ShellProps & { children: ReactNode }) {
  const params = { orgSlug: props.current.slug };
  const matchRoute = useMatchRoute();
  const sections = visibleSections(props.current);
  const active = sections.find((section) => matchRoute({ to: section.to, params, fuzzy: true }));
  return (
    <SidebarProvider
      // The sidebar is not part of a printed page (a receipt).
      className="print:*:data-[slot=sidebar]:hidden"
      style={
        {
          "--sidebar-width": "calc(var(--spacing) * 72)",
          "--header-height": "calc(var(--spacing) * 12)",
        } as CSSProperties
      }
    >
      <Sidebar collapsible="offcanvas" variant="inset" title={m.nav_label()}>
        <SidebarHeader>
          <OrgSwitcher organizations={props.organizations} current={props.current} />
        </SidebarHeader>
        <SidebarContent>
          <Sections orgSlug={props.current.slug} role={props.current.role} sections={sections} active={active} />
        </SidebarContent>
        <SidebarFooter>
          <UserMenu user={props.user} current={props.current} />
        </SidebarFooter>
      </Sidebar>
      <SidebarInset>
        <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b print:hidden">
          <div className="flex w-full items-center gap-1 px-4 lg:gap-2 lg:px-6">
            <SidebarTrigger className="-ms-1" aria-label={m.nav_toggle()} />
            <Separator orientation="vertical" className="mx-2 h-4 data-vertical:self-auto" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>{props.current.name}</BreadcrumbItem>
                {active && (
                  <>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                      <BreadcrumbLink className="text-foreground" render={<Link to={active.to} params={params} />}>
                        {active.title()}
                      </BreadcrumbLink>
                    </BreadcrumbItem>
                  </>
                )}
              </BreadcrumbList>
            </Breadcrumb>
          </div>
        </header>
        <div className="@container/main flex flex-1 flex-col">
          {/* A page with wide tables (the books) marks itself `data-wide` and gets the room. */}
          <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-4 px-4 py-4 has-[[data-wide]]:max-w-6xl md:gap-6 md:py-6 lg:px-6">
            {children}
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
