import type { AppRouterClient } from "@capp/api";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import type { ReactNode } from "react";
import { row } from "~/components/bookkeeping.tsx";
import { orpc } from "~/lib/orpc.ts";

export const queries = (orgSlug: string, partyId: string) => ({
  profile: orpc.directory.getPartyProfile.queryOptions({ input: { orgSlug, id: partyId } }),
  statement: orpc.bookkeeping.partyStatement.queryOptions({ input: { orgSlug, partyId } }),
  history: orpc.bookkeeping.listOperations.queryOptions({ input: { orgSlug, partyId, limit: 30 } }),
});

export type Profile = Awaited<ReturnType<AppRouterClient["directory"]["getPartyProfile"]>>;

export type Statement = Awaited<ReturnType<AppRouterClient["bookkeeping"]["partyStatement"]>>;

/** A line of a list: what it is, a note under it, and a figure or a date against the end. */
export function Line({ title, note, children }: { title: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <li>
      <Item variant="outline">
        <ItemContent>
          <ItemTitle className={row}>{title}</ItemTitle>
          {note && <ItemDescription>{note}</ItemDescription>}
        </ItemContent>
        {children && <ItemActions className="flex-wrap text-sm">{children}</ItemActions>}
      </Item>
    </li>
  );
}

export const lines = "grid gap-2";

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
