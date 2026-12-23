import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Checkbox } from "@capp/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { Field, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Chips, Nothing, PageHeader, RouteError, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { EditPriceForm, NewPriceForm } from "~/components/price-form.tsx";
import { isRetired, type Price, PriceTable } from "~/components/price-table.tsx";
import { client, orpc } from "~/lib/orpc.ts";

// Every price, each under its own code. Owners and admins can add (from scratch or from an
// existing price), edit (amount, shares, dates, tags, conditions), and
// delete prices. Recorded operations carry their own price snapshot so history never shifts.

const searchSchema = z.object({
  q: z.string().max(120).optional(),
  tag: z.string().max(40).optional(),
  retired: z.boolean().optional(),
});

const pricesQuery = (orgSlug: string) => orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } });

const pickersQuery = (orgSlug: string) => orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } });

export const Route = createFileRoute("/org/$orgSlug/prices")({
  validateSearch: searchSchema,
  loader: ({ context: { queryClient }, params: { orgSlug } }) =>
    Promise.all([
      queryClient.ensureQueryData(pricesQuery(orgSlug)),
      queryClient.ensureQueryData(pickersQuery(orgSlug)),
    ]),
  errorComponent: RouteError,
  component: PricesPage,
});

function PricesPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const refresh = useRefreshBooks();
  // Mirrors the server policy (`bk:prices:manage`); the server still enforces it.
  const { role } = Route.useRouteContext().organization;
  const canManage = role === "owner" || role === "admin";
  const { data: prices } = useSuspenseQuery(pricesQuery(orgSlug));
  const { data: pickers } = useSuspenseQuery(pickersQuery(orgSlug));
  const [editing, setEditing] = useState<
    { mode: "create" } | { mode: "copy"; price: Price } | { mode: "edit"; price: Price } | null
  >(null);
  const [deleting, setDeleting] = useState<Price | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const tags = [...new Set(prices.flatMap((price) => price.tags))].sort();
  const query = search.q?.trim().toLowerCase();
  const shown = prices.filter(
    (price) =>
      (search.retired || !isRetired(price)) &&
      (!search.tag || price.tags.includes(search.tag)) &&
      (!query || `${price.code} ${price.name}`.toLowerCase().includes(query)),
  );
  const retiredId = useId();

  async function confirmDelete() {
    if (!deleting) return;
    setIsDeleting(true);
    try {
      await client.bookkeeping.deletePrice({ orgSlug, code: deleting.code });
      await refresh();
      toast.success(m.bk_prices_deleted({ name: deleting.name }));
      setDeleting(null);
    } catch (error) {
      showError(error);
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <>
      <div data-wide hidden />
      <PageHeader title={m.bk_prices()} description={m.bk_prices_description()}>
        {canManage && (
          <Button onClick={() => setEditing({ mode: "create" })}>
            <Plus aria-hidden /> {m.bk_prices_new()}
          </Button>
        )}
      </PageHeader>
      <div className="grid gap-4">
        <Input
          type="search"
          aria-label={m.bk_prices_search()}
          placeholder={m.bk_prices_search()}
          defaultValue={search.q ?? ""}
          onChange={(event) =>
            void navigate({ search: (current) => ({ ...current, q: event.target.value || undefined }), replace: true })
          }
        />
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <Chips
            label={m.bk_prices_tag()}
            value={search.tag ?? ""}
            options={[{ value: "", label: m.dir_filter_any() }, ...tags.map((tag) => ({ value: tag, label: tag }))]}
            onChange={(tag) => void navigate({ search: (current) => ({ ...current, tag: tag || undefined }) })}
          />
          <Field orientation="horizontal" className="w-auto">
            <Checkbox
              id={retiredId}
              checked={search.retired === true}
              onCheckedChange={(checked) =>
                void navigate({ search: (current) => ({ ...current, retired: checked || undefined }) })
              }
            />
            <FieldLabel htmlFor={retiredId}>{m.bk_prices_show_retired()}</FieldLabel>
          </Field>
        </div>
      </div>
      {shown.length === 0 ? (
        <Nothing>{m.dir_none()}</Nothing>
      ) : (
        <PriceTable
          prices={shown}
          cardTypes={pickers.cardTypes}
          onCopy={canManage ? (price) => setEditing({ mode: "copy", price }) : undefined}
          onEdit={canManage ? (price) => setEditing({ mode: "edit", price }) : undefined}
          onDelete={canManage ? (price) => setDeleting(price) : undefined}
        />
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.mode === "create"
                ? m.bk_prices_new()
                : editing?.mode === "copy"
                  ? m.bk_prices_new_from({ name: editing.price.name })
                  : m.bk_prices_edit({ name: editing?.price.name ?? "" })}
            </DialogTitle>
          </DialogHeader>
          {editing?.mode === "create" && (
            <NewPriceForm orgSlug={orgSlug} pickers={pickers} knownTags={tags} onDone={() => setEditing(null)} />
          )}
          {editing?.mode === "copy" && (
            <NewPriceForm
              orgSlug={orgSlug}
              source={editing.price}
              pickers={pickers}
              knownTags={tags}
              onDone={() => setEditing(null)}
            />
          )}
          {editing?.mode === "edit" && (
            <EditPriceForm
              orgSlug={orgSlug}
              price={editing.price}
              federations={pickers.federations}
              onDone={() => setEditing(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_prices_delete_title({ name: deleting?.name ?? "" })}</DialogTitle>
            <DialogDescription>{m.bk_prices_delete_description()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {m.cancel()}
            </Button>
            <Button variant="destructive" disabled={isDeleting} onClick={() => void confirmDelete()}>
              {m.bk_prices_delete({ name: deleting?.code ?? "" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
