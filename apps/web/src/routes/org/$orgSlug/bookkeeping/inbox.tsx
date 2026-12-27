import { formatDay, recipeTitle } from "@capp/i18n/bookkeeping";
import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@capp/ui/components/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CheckCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  DraftActions,
  Nothing,
  PageHeader,
  RouteError,
  showWarnings,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

const queries = (orgSlug: string) => ({
  catalog: orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } }),
  drafts: orpc.bookkeeping.listOperations.queryOptions({ input: { orgSlug, status: "draft" } }),
});

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/inbox")({
  head: () => pageTitle(m.bk_inbox()),
  loader: ({ context: { queryClient }, params: { orgSlug } }) =>
    Promise.all(Object.values(queries(orgSlug)).map((options) => queryClient.ensureQueryData(options as never))),
  errorComponent: RouteError,
  component: InboxPage,
});

function InboxPage() {
  const { orgSlug } = Route.useParams();
  const { organization } = Route.useRouteContext();
  const { data: catalog } = useSuspenseQuery(queries(orgSlug).catalog);
  const { data: drafts } = useSuspenseQuery(queries(orgSlug).drafts);
  // Approving is recording: only an officer who could have recorded it themselves may.
  const officer = organization.role === "owner" || organization.role === "admin";
  const canPost = (recipeId: string) =>
    catalog.recipes.find((recipe) => recipe.recipeId === recipeId)?.access === "post";

  const approvable = drafts.filter((draft) => officer && canPost(draft.recipeId));

  return (
    <>
      <PageHeader title={m.bk_inbox()} description={m.bk_inbox_description()}>
        {approvable.length > 1 && <ApproveAll orgSlug={orgSlug} drafts={approvable} />}
      </PageHeader>
      {drafts.length === 0 && <Nothing>{m.bk_inbox_empty()}</Nothing>}
      <ul className="grid gap-3">
        {drafts.map((draft) => (
          <li key={draft.id}>
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>{recipeTitle(draft.recipeId)}</h2>
                </CardTitle>
                <CardDescription>{formatDay(draft.occurredOn)}</CardDescription>
                <CardAction>
                  <Badge variant="outline">
                    {draft.channel === "mcp_agent" ? m.bk_channel_ai() : m.bk_channel_staff()}
                  </Badge>
                </CardAction>
              </CardHeader>
              {/* The sentence an assistant reads back, word for word: Italian, like the books. */}
              <CardContent lang="it" className="text-sm">
                {draft.summaryIt}
              </CardContent>
              <CardFooter>
                <DraftActions orgSlug={orgSlug} operation={draft} canApprove={officer && canPost(draft.recipeId)} />
              </CardFooter>
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}

type Draft = { id: string; recipeId: string; occurredOn: string; createdAt: number };

/** Confirms every draft this officer may record, after one question: it is as many operations in the books. */
function ApproveAll({ orgSlug, drafts }: { orgSlug: string; drafts: Draft[] }) {
  const [open, setOpen] = useState(false);
  const refresh = useRefreshBooks();
  const approve = useMutation({
    mutationFn: async () => {
      let recorded = 0;
      // One at a time and oldest first, so receipts are numbered in the order things happened.
      // A refusal is reported under its own name and does not stop the rest.
      const oldestFirst = [...drafts].sort(
        (a, b) => a.occurredOn.localeCompare(b.occurredOn) || a.createdAt - b.createdAt,
      );
      for (const draft of oldestFirst) {
        try {
          showWarnings((await client.bookkeeping.approveDraft({ orgSlug, id: draft.id })).warnings);
          recorded += 1;
        } catch (error) {
          toast.error(`${recipeTitle(draft.recipeId)}, ${formatDay(draft.occurredOn)}: ${translateDomainError(error)}`);
        }
      }
      return recorded;
    },
    onSuccess: async (recorded) => {
      await refresh();
      setOpen(false);
      if (recorded > 0) toast.success(m.bk_inbox_approved({ count: recorded }));
    },
  });
  const label = m.bk_inbox_approve_all({ count: drafts.length });
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <CheckCheck aria-hidden /> {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_inbox_approve_all_title({ count: drafts.length })}</DialogTitle>
            <DialogDescription>{m.bk_inbox_approve_all_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
            <Button disabled={approve.isPending} onClick={() => approve.mutate()}>
              <CheckCheck aria-hidden /> {label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
