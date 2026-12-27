import { priceUseLabel } from "@capp/i18n/bookkeeping";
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
import { Chips, Nothing, RouteError, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { PriceForm } from "~/components/price-form.tsx";
import { PriceTable } from "~/components/price-table.tsx";
import { isOfficer } from "~/lib/areas.ts";
import { type Price, pickersQuery, pricesQuery } from "~/lib/courses.ts";
import { client } from "~/lib/orpc.ts";
import { isRetired, useOf, usesOf } from "~/lib/prices.ts";

// Every price and what it is for. Owners and admins can add (from scratch or from an existing price),
// edit and delete prices. Recorded operations carry their own price snapshot so history never shifts.

const searchSchema = z.object({
  q: z.string().max(120).optional(),
  use: z.string().max(40).optional(),
  retired: z.boolean().optional(),
});

export const Route = createFileRoute("/org/$orgSlug/settings/prices")({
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
  const { role, modules } = Route.useRouteContext().organization;
  const canManage = isOfficer(role);
  const { data: prices } = useSuspenseQuery(pricesQuery(orgSlug));
  const { data: pickers } = useSuspenseQuery(pickersQuery(orgSlug));
  const [editing, setEditing] = useState<
    { mode: "create" } | { mode: "copy"; price: Price } | { mode: "edit"; price: Price } | null
  >(null);
  const [deleting, setDeleting] = useState<Price | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const uses = usesOf(modules.capabilities);
  const query = search.q?.trim().toLowerCase();
  // Those for the same thing together, in the order of the filter; what only the club knows the use of, last.
  const rank = (price: Price) => {
    const use = useOf(price);
    return use ? uses.indexOf(use) : uses.length;
  };
  const shown = prices
    .filter(
      (price) =>
        (search.retired || !isRetired(price)) &&
        (!search.use || useOf(price) === search.use) &&
        (!query || `${price.code} ${price.name}`.toLowerCase().includes(query)),
    )
    .sort((a, b) => rank(a) - rank(b));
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted-foreground text-sm">{m.bk_prices_description()}</p>
        {canManage && (
          <Button onClick={() => setEditing({ mode: "create" })}>
            <Plus aria-hidden /> {m.bk_prices_new()}
          </Button>
        )}
      </div>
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
            label={m.bk_prices_use()}
            value={search.use ?? "any"}
            options={[
              { value: "any", label: m.dir_filter_any() },
              ...uses.map((use) => ({ value: use, label: priceUseLabel(use) })),
            ]}
            onChange={(use) =>
              void navigate({ search: (current) => ({ ...current, use: use === "any" ? undefined : use }) })
            }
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
          {editing && (
            <PriceForm
              orgSlug={orgSlug}
              price={editing.mode === "create" ? undefined : editing.price}
              editing={editing.mode === "edit"}
              uses={uses}
              takenCodes={prices.map((price) => price.code)}
              pickers={pickers}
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
              {m.bk_prices_remove()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
