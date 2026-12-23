import type { AppRouterClient } from "@capp/api";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { Input } from "@capp/ui/components/input";
import { cn } from "@capp/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Download, Filter, UserPlus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  Chips,
  MoreFilters,
  Nothing,
  PageHeader,
  RouteError,
  showError,
  useAddKeys,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import { cell } from "~/components/books.tsx";
import { byText, columnsOf, DataTable } from "~/components/data-table.tsx";
import { accessLabel, LinkTabs, PartyForm, tagLabel } from "~/components/directory.tsx";
import { useCardName } from "~/components/membership.tsx";
import { client, orpc } from "~/lib/orpc.ts";

// The address book: everyone the club deals with, what they owe and are owed. No account codes
// here: those stay in the books.

const searchSchema = z.object({
  tab: z.enum(["members", "staff", "customers", "suppliers", "all"]).optional(),
  balance: z.enum(["receivable", "payable", "nettable", "deposit"]).optional(),
  membership: z.enum(["active", "expired"]).optional(),
  q: z.string().max(120).optional(),
});
type Search = z.infer<typeof searchSchema>;
type Party = Awaited<ReturnType<AppRouterClient["directory"]["listParties"]>>[number];

const filterOf = ({ tab = "all", balance, membership, q }: Search) => ({
  tab,
  ...(balance ? { balance } : {}),
  ...(membership ? { membership } : {}),
  ...(q ? { q } : {}),
});

export const Route = createFileRoute("/org/$orgSlug/directory/")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    queryClient.ensureQueryData(orpc.directory.listParties.queryOptions({ input: { orgSlug, ...filterOf(deps) } })),
  errorComponent: RouteError,
  component: DirectoryPage,
});

const tabs = [
  ["members", m.dir_tab_members],
  ["staff", m.dir_tab_staff],
  ["customers", m.dir_tab_customers],
  ["suppliers", m.dir_tab_suppliers],
  ["all", m.dir_tab_all],
] as const;

function DirectoryPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const { role } = Route.useRouteContext().organization;
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate({ from: Route.fullPath });
  const tab = search.tab ?? "all";
  // Mirrors the server policy (packages/core/src/rbac.ts); the server still enforces it.
  const officer = role === "owner" || role === "admin";
  const exportHref = `/api/rest/orgs/${orgSlug}/directory/exports/xlsx?${new URLSearchParams(filterOf(search))}`;

  return (
    <>
      <PageHeader title={m.dir_title()} description={m.dir_description()}>
        <div className="flex flex-wrap gap-2">
          {role !== "instructor" && role !== "member" && (
            <Link
              to="/org/$orgSlug/directory/audiences"
              params={{ orgSlug }}
              className={buttonVariants({ variant: "outline" })}
            >
              <Filter aria-hidden /> {m.crm_audiences_title()}
            </Link>
          )}
          {role !== "instructor" && role !== "member" && (
            <a href={exportHref} download className={buttonVariants({ variant: "outline" })}>
              <Download aria-hidden /> {m.dir_export()}
            </a>
          )}
          {officer && (
            <Button onClick={() => setAdding(true)}>
              <UserPlus aria-hidden /> {m.dir_add_party()}
            </Button>
          )}
        </div>
      </PageHeader>

      <LinkTabs
        label={m.dir_title()}
        value={tab}
        tabs={tabs.map(
          ([key, label]) =>
            [
              key,
              label(),
              <Link key={key} to="/org/$orgSlug/directory" params={{ orgSlug }} search={{ tab: key }} />,
            ] as const,
        )}
      >
        <div className="grid gap-4">
          <Input
            type="search"
            aria-label={m.bk_people_search()}
            placeholder={m.bk_people_search()}
            defaultValue={search.q ?? ""}
            onChange={(event) =>
              void navigate({
                search: (current) => ({ ...current, q: event.target.value || undefined }),
                replace: true,
              })
            }
          />
          {role !== "instructor" && role !== "member" && (
            <MoreFilters active={[search.balance, search.membership].filter(Boolean).length}>
              <div className="flex flex-wrap gap-x-6 gap-y-3">
                <Chips
                  label={m.dir_filter_balance()}
                  value={search.balance ?? "any"}
                  options={[
                    { value: "any", label: m.dir_filter_any() },
                    { value: "receivable", label: m.dir_filter_receivable() },
                    { value: "payable", label: m.dir_filter_payable() },
                    { value: "nettable", label: m.dir_filter_nettable() },
                    { value: "deposit", label: m.dir_filter_deposit() },
                  ]}
                  onChange={(value) =>
                    void navigate({
                      search: (current) => ({
                        ...current,
                        balance: value === "any" ? undefined : (value as Search["balance"]),
                      }),
                    })
                  }
                />
                <Chips
                  label={m.dir_filter_card()}
                  value={search.membership ?? "any"}
                  options={[
                    { value: "any", label: m.dir_filter_any() },
                    { value: "active", label: m.dir_filter_card_active() },
                    { value: "expired", label: m.dir_filter_card_expired() },
                  ]}
                  onChange={(value) =>
                    void navigate({
                      search: (current) => ({
                        ...current,
                        membership: value === "any" ? undefined : (value as Search["membership"]),
                      }),
                    })
                  }
                />
              </div>
            </MoreFilters>
          )}
        </div>
        <PartyTable orgSlug={orgSlug} search={search} showAccess={tab === "staff"} />
      </LinkTabs>

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.dir_add_party()}</DialogTitle>
          </DialogHeader>
          <AddParty orgSlug={orgSlug} onDone={() => setAdding(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

const column = columnsOf<Party>();

function PartyTable({ orgSlug, search, showAccess }: { orgSlug: string; search: Search; showAccess: boolean }) {
  const { data: parties } = useSuspenseQuery(
    orpc.directory.listParties.queryOptions({ input: { orgSlug, ...filterOf(search) } }),
  );
  const columns = useMemo(
    () =>
      column.columns([
        column.accessor("displayName", {
          header: () => m.dir_col_name(),
          sortFn: byText,
          cell: ({ row }) => (
            <Link
              to="/org/$orgSlug/directory/$partyId"
              params={{ orgSlug, partyId: row.original.id }}
              className="flex min-h-10 items-center px-2 py-1 font-medium"
            >
              {row.original.displayName}
            </Link>
          ),
        }),
        column.display({
          id: "roles",
          header: () => m.dir_col_roles(),
          cell: ({ row }) => <Roles orgSlug={orgSlug} party={row.original} />,
        }),
        column.accessor((party) => party.balances.receivableDueCents, {
          id: "owesUs",
          header: () => m.dir_col_owes_us(),
          meta: { numeric: true },
          cell: (context) => cell(context.getValue()),
        }),
        column.accessor((party) => party.balances.payableDueCents, {
          id: "weOwe",
          header: () => m.dir_col_we_owe(),
          meta: { numeric: true },
          cell: (context) => cell(context.getValue()),
        }),
        column.accessor((party) => party.balances.netPositionCents, {
          id: "net",
          header: () => m.dir_col_net(),
          meta: { numeric: true },
          cell: (context) => (
            <span className={cn(context.getValue() > 0 && "text-destructive")}>{cell(context.getValue())}</span>
          ),
        }),
        ...(showAccess
          ? [
              column.accessor((party) => accessLabel(party.access), {
                id: "access",
                header: () => m.dir_col_access(),
                sortFn: byText,
              }),
            ]
          : []),
      ]),
    [orgSlug, showAccess],
  );
  if (parties.length === 0) return <Nothing>{m.bk_people_none()}</Nothing>;
  return (
    <DataTable
      columns={columns}
      data={parties}
      rowId={(party) => party.id}
      rowClassName={(party) => cn(!party.active && "text-muted-foreground")}
    />
  );
}

function Roles({ orgSlug, party }: { orgSlug: string; party: Party }) {
  const cardName = useCardName(orgSlug);
  return (
    <span className="flex flex-wrap gap-1">
      {party.membership &&
        (party.membership.cardTypes ?? [party.membership.cardType]).map((cardType) => (
          <Badge key={cardType} variant={party.membership?.current ? "secondary" : "outline"}>
            {m.dir_card({ card: cardName(cardType), year: party.membership?.seasonYear ?? 0 })}
          </Badge>
        ))}
      {party.membership?.pendingPayment && <Badge variant="outline">{m.mem_status_pending_payment()}</Badge>}
      {party.membership && party.medicalCert.status !== "valid" && (
        <Badge variant="outline">
          {party.medicalCert.status === "expiring_soon"
            ? m.med_status_expiring_soon()
            : party.medicalCert.status === "pending_review"
              ? m.med_status_pending_review()
              : party.medicalCert.status === "expired"
                ? m.med_status_expired()
                : party.medicalCert.status === "rejected"
                  ? m.med_status_rejected()
                  : m.med_status_missing()}
        </Badge>
      )}
      {party.tags
        .filter((tag) => tag !== "member")
        .map((tag) => (
          <Badge key={tag} variant="outline">
            {tagLabel(tag)}
          </Badge>
        ))}
    </span>
  );
}

function AddParty({ orgSlug, onDone }: { orgSlug: string; onDone: () => void }) {
  const navigate = useNavigate();
  const addKey = useAddKeys();
  const refresh = useRefreshBooks();
  return (
    <PartyForm
      submitLabel={m.dir_add_party()}
      onSubmit={async (values) => {
        try {
          const payload = {
            orgSlug,
            kind: values.kind,
            ...(values.kind === "person"
              ? { firstName: values.firstName, lastName: values.lastName, birthDate: values.birthDate || null }
              : { displayName: values.displayName, vatNumber: values.vatNumber }),
            taxCode: values.taxCode,
            email: values.email,
            phone: values.phone,
            notes: values.notes,
            tags: values.tags,
            ...(values.tags.includes("federation") ? { code: values.code } : {}),
            idempotencyKey: addKey(JSON.stringify(values)),
          };
          const party = await client.directory.createParty(payload);
          await refresh();
          toast.success(m.bk_person_added({ name: party.displayName }));
          onDone();
          await navigate({ to: "/org/$orgSlug/directory/$partyId", params: { orgSlug, partyId: party.id } });
        } catch (error) {
          showError(error);
        }
      }}
    />
  );
}
