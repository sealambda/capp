import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { cn } from "@capp/ui/lib/utils";
import { Pencil, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Chips, Nothing, PageHeader, row } from "./bookkeeping.tsx";

type Entry = { id: string; code: string; name: string; active: boolean };

/** A page listing records known by a code and a name (the boats), each edited in a dialog. */
export function Catalog<T extends Entry>({
  title,
  description,
  items,
  hint,
  canManage,
  children,
}: {
  title: string;
  description: string;
  items: T[];
  /** What the second line says after the code. */
  hint: (item: T) => string;
  canManage: boolean;
  /** The form for one item, or for a new one; `close` once it is saved. */
  children: (item: T | undefined, close: () => void) => ReactNode;
}) {
  const [editing, setEditing] = useState<{ item?: T } | null>(null);
  const close = () => setEditing(null);
  return (
    <>
      <PageHeader title={title} description={description}>
        {canManage && (
          <Button onClick={() => setEditing({})}>
            <Plus aria-hidden /> {m.dir_catalog_add()}
          </Button>
        )}
      </PageHeader>
      {items.length === 0 && <Nothing>{m.dir_none()}</Nothing>}
      <ul className="grid gap-2">
        {items.map((item) => (
          <li key={item.id}>
            <Item variant="outline">
              <ItemContent className={cn(!item.active && "text-muted-foreground line-through")}>
                <ItemTitle className={row}>{item.name}</ItemTitle>
                <ItemDescription>{[item.code, hint(item)].filter(Boolean).join(" · ")}</ItemDescription>
              </ItemContent>
              {canManage && (
                <ItemActions>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${m.bk_draft_edit()} ${item.name}`}
                    onClick={() => setEditing({ item })}
                  >
                    <Pencil aria-hidden />
                  </Button>
                </ItemActions>
              )}
            </Item>
          </li>
        ))}
      </ul>
      <Dialog open={editing !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing?.item?.name ?? m.dir_catalog_add()}</DialogTitle>
          </DialogHeader>
          {editing && children(editing.item, close)}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Still in use, or retired: a retired record leaves the forms and keeps its history. */
export function InUse({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  return (
    <Chips
      label={m.dir_in_use()}
      value={value ? "yes" : "no"}
      options={[
        { value: "yes", label: m.dir_active() },
        { value: "no", label: m.dir_retired() },
      ]}
      onChange={(next) => onChange(next === "yes")}
    />
  );
}
