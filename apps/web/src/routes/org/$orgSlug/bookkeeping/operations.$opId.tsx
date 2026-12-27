import { formatDay, recipeTitle, summarizeOperation } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader } from "@capp/ui/components/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { FieldGroup } from "@capp/ui/components/field";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ReceiptText, Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  DraftActions,
  PageHeader,
  RouteError,
  StatusBadge,
  showError,
  useRefreshBooks,
} from "~/components/bookkeeping.tsx";
import { submit, useAppForm } from "~/components/form.tsx";
import { client, orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

const queries = (orgSlug: string, id: string) => ({
  catalog: orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } }),
  operation: orpc.bookkeeping.getOperation.queryOptions({ input: { orgSlug, id } }),
});

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/operations/$opId")({
  head: () => pageTitle(m.bk_title()),
  loader: ({ context: { queryClient }, params: { orgSlug, opId } }) =>
    Promise.all(Object.values(queries(orgSlug, opId)).map((options) => queryClient.ensureQueryData(options as never))),
  errorComponent: RouteError,
  component: OperationPage,
});

const voidSchema = z.object({ reason: z.string().trim().min(1).max(500) });

function OperationPage() {
  const { orgSlug, opId } = Route.useParams();
  const { me, organization } = Route.useRouteContext();
  const navigate = useNavigate();
  const refresh = useRefreshBooks();
  const { data: catalog } = useSuspenseQuery(queries(orgSlug, opId).catalog);
  const { data: operation } = useSuspenseQuery(queries(orgSlug, opId).operation);
  const [voiding, setVoiding] = useState(false);
  const { role } = organization;
  const officer = role === "owner" || role === "admin";
  const canPost = catalog.recipes.find((recipe) => recipe.recipeId === operation.recipeId)?.access === "post";
  // The treasurer cancels anything; an instructor their own outing of the day (the server decides).
  const canVoid = role === "owner" || (role === "instructor" && operation.createdByUserId === me.user.id);

  const form = useAppForm({
    defaultValues: { reason: "" },
    validators: { onChange: voidSchema },
    onSubmit: async ({ value }) => {
      try {
        await client.bookkeeping.voidOperation({ orgSlug, id: opId, ...voidSchema.parse(value) });
      } catch (error) {
        showError(error);
        return;
      }
      await refresh();
      setVoiding(false);
      toast.success(m.bk_voided());
    },
  });

  return (
    <>
      <PageHeader title={recipeTitle(operation.recipeId)} />
      <Card>
        <CardHeader>
          <CardDescription>{formatDay(operation.occurredOn, { dateStyle: "full" })}</CardDescription>
          <CardAction>
            <StatusBadge operation={operation} />
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-2">
          <p className="text-lg">{summarizeOperation(operation.summary)}</p>
          {operation.voidReason && (
            <p className="text-muted-foreground text-sm">{m.bk_void_reason_shown({ reason: operation.voidReason })}</p>
          )}
        </CardContent>
      </Card>

      {operation.status === "draft" && (
        <DraftActions
          orgSlug={orgSlug}
          operation={operation}
          canApprove={officer && canPost}
          onDone={(action) =>
            action === "discard" && void navigate({ to: "/org/$orgSlug/bookkeeping/inbox", params: { orgSlug } })
          }
        />
      )}
      <div className="flex flex-wrap gap-2">
        {operation.receiptId && (
          <Link
            to="/org/$orgSlug/bookkeeping/receipts/$receiptId"
            params={{ orgSlug, receiptId: operation.receiptId }}
            className={buttonVariants({ variant: "outline" })}
          >
            <ReceiptText aria-hidden /> {m.bk_receipt_open()}
          </Link>
        )}
        {operation.status === "posted" && canVoid && (
          <Button variant="ghost" onClick={() => setVoiding(true)}>
            <Undo2 aria-hidden /> {m.bk_void()}
          </Button>
        )}
      </div>
      {/* The secretary records but cannot cancel: say who can, in place of the missing button. */}
      {operation.status === "posted" && officer && !canVoid && (
        <p className="text-muted-foreground text-sm">{m.bk_void_owner_only()}</p>
      )}

      <Dialog open={voiding} onOpenChange={setVoiding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_void_title()}</DialogTitle>
            <DialogDescription>{m.bk_void_description()}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit(form)} noValidate>
            <FieldGroup>
              <form.AppField name="reason">
                {(field) => <field.TextField label={m.bk_void_reason()} autoFocus />}
              </form.AppField>
              <DialogFooter>
                <DialogClose render={<Button type="button" variant="outline" />}>{m.bk_void_keep()}</DialogClose>
                <form.AppForm>
                  <form.SubmitButton variant="destructive">{m.bk_void()}</form.SubmitButton>
                </form.AppForm>
              </DialogFooter>
            </FieldGroup>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
