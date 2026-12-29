import type { AppRouterClient } from "@capp/api";
import { recipeHint, recipeTitle } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronUp, Pin, PinOff, Plus, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { client, orpc } from "~/lib/orpc.ts";
import { Chips, OperationList, showError, useRefreshBooks } from "./bookkeeping.tsx";

// Recording, and what was recorded last: on the officers' dashboard and on an instructor's home.

type Catalog = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listRecipes"]>>;

/** How many of the last operations a hub lists. */
const recentLimit = (role: string) => (role === "instructor" ? 10 : 20);

/** What both homes read; loaders and components build their queries here, so they cannot drift apart. */
export const hubQueries = (orgSlug: string, role: string) => ({
  catalog: orpc.bookkeeping.listRecipes.queryOptions({ input: { orgSlug } }),
  pickers: orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } }),
  recent: orpc.bookkeeping.listOperations.queryOptions({ input: { orgSlug, limit: recentLimit(role) } }),
});
/**
 * The forms of every day, with the rest in the dialog. An officer chooses which sit on the page
 * (`customizable`); an instructor has two, always the same.
 */
export function Dock({
  orgSlug,
  catalog,
  defaultDock,
  customizable = false,
}: {
  orgSlug: string;
  catalog: Catalog;
  defaultDock: string[];
  customizable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [saving, setSaving] = useState(false);
  const refresh = useRefreshBooks();
  // Opening balances are recorded once, by an import: nothing to choose from here.
  const usable = catalog.recipes.filter((recipe) => recipe.access !== "none" && recipe.recipeId !== "opening_balances");
  const pinned = (customizable ? catalog.pinnedRecipes : null) ?? defaultDock;
  const first = pinned.flatMap((recipeId) => usable.filter((recipe) => recipe.recipeId === recipeId));
  const rest = usable.filter((recipe) => !pinned.includes(recipe.recipeId));
  if (usable.length === 0) return null;

  const savePinned = async (next: string[] | null) => {
    setSaving(true);
    try {
      await client.bookkeeping.updatePinnedRecipes({ orgSlug, recipeIds: next });
      await refresh();
      toast.success(m.dir_saved());
    } catch (error) {
      showError(error);
    } finally {
      setSaving(false);
    }
  };

  const move = (index: number, delta: -1 | 1) => {
    const active = first.map((recipe) => recipe.recipeId);
    const target = index + delta;
    if (target < 0 || target >= active.length) return;
    const next = [...active];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    void savePinned(next);
  };

  const togglePin = (recipeId: string) => {
    const active = first.map((recipe) => recipe.recipeId);
    const next = active.includes(recipeId) ? active.filter((id) => id !== recipeId) : [...active, recipeId];
    void savePinned(next);
  };

  // The first form of the dock is what this person records most: it is the page's one filled button.
  const tileOf = (recipe: Catalog["recipes"][number], primary = false) => (
    <Link
      key={recipe.recipeId}
      to="/org/$orgSlug/bookkeeping/new/$recipeId"
      params={{ orgSlug, recipeId: recipe.recipeId }}
      className={buttonVariants({ variant: primary ? "default" : "outline", size: "lg" })}
      onClick={() => setOpen(false)}
    >
      {recipeTitle(recipe.recipeId)}
      {recipe.access === "draft" && <Badge variant="secondary">{m.bk_needs_confirmation()}</Badge>}
    </Link>
  );

  return (
    <nav aria-label={m.bk_record()} className="flex flex-wrap gap-2">
      {first.map((recipe, index) => tileOf(recipe, index === 0))}
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <Plus aria-hidden /> {m.bk_more_operations()}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_more_operations()}</DialogTitle>
          </DialogHeader>
          {/* The forms used once a month: each says what it is for, since its name alone may not.
              The list scrolls inside the dialog, and an explanation is never cut short. */}
          <ul className="grid max-h-[70dvh] gap-2 overflow-y-auto">
            {(rest.length > 0 ? rest : usable).map((recipe) => (
              <li key={recipe.recipeId}>
                <Item
                  variant="outline"
                  size="sm"
                  render={
                    <Link
                      to="/org/$orgSlug/bookkeeping/new/$recipeId"
                      params={{ orgSlug, recipeId: recipe.recipeId }}
                      onClick={() => setOpen(false)}
                    />
                  }
                >
                  <ItemContent>
                    <ItemTitle>{recipeTitle(recipe.recipeId)}</ItemTitle>
                    {recipeHint(recipe.recipeId) && (
                      <ItemDescription className="line-clamp-none">{recipeHint(recipe.recipeId)}</ItemDescription>
                    )}
                  </ItemContent>
                  {recipe.access === "draft" && (
                    <ItemActions>
                      <Badge variant="secondary">{m.bk_needs_confirmation()}</Badge>
                    </ItemActions>
                  )}
                </Item>
              </li>
            ))}
          </ul>
          {/* Choosing which forms sit on the page is done once: it lives here, off the page itself. */}
          {customizable && (
            <DialogFooter>
              <Button
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  setCustomizing(true);
                }}
              >
                <SlidersHorizontal aria-hidden /> {m.bk_dock_customize()}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={customizing} onOpenChange={setCustomizing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.bk_dock_customize()}</DialogTitle>
          </DialogHeader>
          <p className="text-muted-foreground text-sm">{m.bk_dock_customize_hint()}</p>
          <div className="grid gap-2">
            {first.map((recipe, index) => (
              <div
                key={recipe.recipeId}
                className="flex items-center justify-between gap-2 rounded-md border px-3 py-2"
              >
                <span className="truncate font-medium text-sm">{recipeTitle(recipe.recipeId)}</span>
                <span className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={saving || index === 0}
                    aria-label={m.bk_dock_move_up()}
                    onClick={() => move(index, -1)}
                  >
                    <ChevronUp aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={saving || index === first.length - 1}
                    aria-label={m.bk_dock_move_down()}
                    onClick={() => move(index, 1)}
                  >
                    <ChevronDown aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={saving}
                    aria-label={m.bk_dock_unpin()}
                    onClick={() => togglePin(recipe.recipeId)}
                  >
                    <PinOff aria-hidden />
                  </Button>
                </span>
              </div>
            ))}
            {rest.map((recipe) => (
              <div
                key={recipe.recipeId}
                className="flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-muted-foreground"
              >
                <span className="truncate text-sm">{recipeTitle(recipe.recipeId)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => togglePin(recipe.recipeId)}
                >
                  <Pin aria-hidden /> {m.bk_dock_pin()}
                </Button>
              </div>
            ))}
          </div>
          {catalog.pinnedRecipes !== null && (
            <Button type="button" variant="outline" disabled={saving} onClick={() => void savePinned(null)}>
              {m.bk_dock_reset()}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </nav>
  );
}

/** What happened last, a page at a time. An instructor's own are few: no filter. */
export function Recent({ orgSlug, viewer }: { orgSlug: string; viewer: string }) {
  const limit = recentLimit(viewer);
  const [status, setStatus] = useState<"all" | "posted" | "voided">("all");
  const [extra, setExtra] = useState<Awaited<ReturnType<typeof client.bookkeeping.listOperations>>>([]);
  const [ended, setEnded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const all = useSuspenseQuery(hubQueries(orgSlug, viewer).recent);
  const filtered = useQuery({
    ...orpc.bookkeeping.listOperations.queryOptions({
      input: { orgSlug, limit, status: status === "all" ? "posted" : status },
    }),
    enabled: status !== "all",
  });
  const firstPage = status === "all" ? all.data : filtered.data;
  const operations = firstPage ? [...firstPage, ...extra] : undefined;
  const lastPageLen = extra.length > 0 ? undefined : firstPage?.length;
  const canLoadMore = Boolean(
    operations && operations.length > 0 && !ended && (extra.length > 0 || lastPageLen === limit),
  );
  const changeStatus = (next: typeof status) => {
    setStatus(next);
    setExtra([]);
    setEnded(false);
  };
  const loadMore = async () => {
    const last = operations?.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const page = await client.bookkeeping.listOperations({
        orgSlug,
        limit,
        ...(status === "all" ? {} : { status }),
        cursor: `${last.occurredOn}~${last.id}`,
      });
      setExtra((cur) => [...cur, ...page]);
      if (page.length < limit) setEnded(true);
    } catch (error) {
      showError(error);
    } finally {
      setLoadingMore(false);
    }
  };
  return (
    <section className="grid gap-3">
      <h2 className="font-medium">{m.bk_recent()}</h2>
      {viewer !== "instructor" && (
        <Chips
          label={m.bk_recent_filter()}
          value={status}
          options={[
            { value: "all", label: m.bk_recent_all() },
            { value: "posted", label: m.bk_recent_posted() },
            // No drafts here: they wait in the inbox, one line above and in the sidebar.
            { value: "voided", label: m.bk_recent_voided() },
          ]}
          onChange={(value) => changeStatus(value as typeof status)}
        />
      )}
      <OperationList orgSlug={orgSlug} operations={operations} empty={m.bk_recent_empty()} />
      {canLoadMore && (
        <Button variant="outline" className="justify-self-start" disabled={loadingMore} onClick={() => void loadMore()}>
          {m.books_more()}
        </Button>
      )}
    </section>
  );
}
