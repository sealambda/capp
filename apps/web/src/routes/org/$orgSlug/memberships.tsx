import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Input } from "@capp/ui/components/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@capp/ui/components/tabs";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { PageHeader, RouteError } from "~/components/bookkeeping.tsx";
import { CertPreviewDialog } from "~/components/membership.tsx";
import { FederationCardsTab, PendingPaymentTab } from "~/components/membership-cards.tsx";
import { MedicalCertsTab } from "~/components/membership-certs.tsx";
import { RequestsTab } from "~/components/membership-requests.tsx";
import { orpc } from "~/lib/orpc.ts";

export const Route = createFileRoute("/org/$orgSlug/memberships")({
  beforeLoad: ({ context: { organization }, params: { orgSlug } }) => {
    if (organization.role !== "owner" && organization.role !== "admin") {
      throw redirect({
        to: "/org/$orgSlug",
        params: { orgSlug },
      });
    }
  },
  head: () => ({
    meta: [{ title: `${m.mem_title()} · capp` }],
  }),
  errorComponent: RouteError,
  component: MembershipsWorkbench,
});

function MembershipsWorkbench() {
  const { orgSlug } = Route.useParams();
  const [search, setSearch] = useState("");
  const [previewFile, setPreviewFile] = useState<File | null>(null);

  const cardTypesQuery = useQuery(
    orpc.memberships.listCardTypes.queryOptions({ input: { orgSlug, activeOnly: false } }),
  );
  const waitingRequests = useQuery(
    orpc.memberships.listRequests.queryOptions({ input: { orgSlug, status: "submitted" } }),
  );
  const pendingCards = useQuery(orpc.memberships.listPendingPayment.queryOptions({ input: { orgSlug } }));
  const waitingFederation = useQuery(
    orpc.memberships.listFederationCards.queryOptions({ input: { orgSlug, status: "to_issue" } }),
  );
  const waitingCerts = useQuery(
    orpc.memberships.listMedicalCerts.queryOptions({ input: { orgSlug, status: "pending_review" } }),
  );

  const cardTypes = cardTypesQuery.data ?? [];
  const reqCount = waitingRequests.data?.length ?? 0;
  const pendingPeopleCount = new Set((pendingCards.data ?? []).map((card) => `${card.partyId}:${card.seasonYear}`))
    .size;
  const fedCount = waitingFederation.data?.length ?? 0;
  const certCount = waitingCerts.data?.length ?? 0;
  const totalWaiting = reqCount + pendingPeopleCount + fedCount + certCount;

  const description =
    totalWaiting > 0 ? m.mem_summary_waiting({ count: String(totalWaiting) }) : m.mem_summary_all_clear();

  return (
    <>
      <PageHeader title={m.mem_title()} description={description} />

      <div className="sm:max-w-sm">
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={m.mem_search_placeholder()}
          aria-label={m.mem_search_placeholder()}
        />
      </div>

      <Tabs defaultValue="requests" className="grid gap-4">
        {/* More tabs than a phone is wide: the strip scrolls sideways, as the directory's does. */}
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="requests" className="gap-1.5">
              <span>{m.mem_tab_requests()}</span>
              {reqCount > 0 && <Badge variant="secondary">{reqCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="pending" className="gap-1.5">
              <span>{m.mem_tab_pending()}</span>
              {pendingPeopleCount > 0 && <Badge variant="secondary">{pendingPeopleCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="federation" className="gap-1.5">
              <span>{m.mem_tab_federation()}</span>
              {fedCount > 0 && <Badge variant="secondary">{fedCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="certs" className="gap-1.5">
              <span>{m.mem_tab_certs()}</span>
              {certCount > 0 && <Badge variant="secondary">{certCount}</Badge>}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="requests">
          <RequestsTab orgSlug={orgSlug} cardTypes={cardTypes} search={search} onPreview={setPreviewFile} />
        </TabsContent>
        <TabsContent value="pending">
          <PendingPaymentTab orgSlug={orgSlug} cardTypes={cardTypes} search={search} />
        </TabsContent>
        <TabsContent value="federation">
          <FederationCardsTab orgSlug={orgSlug} cardTypes={cardTypes} search={search} />
        </TabsContent>
        <TabsContent value="certs">
          <MedicalCertsTab orgSlug={orgSlug} search={search} onPreview={setPreviewFile} />
        </TabsContent>
      </Tabs>

      <CertPreviewDialog file={previewFile} onClose={() => setPreviewFile(null)} />
    </>
  );
}
