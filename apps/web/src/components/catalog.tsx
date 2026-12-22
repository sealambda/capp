import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@capp/ui/components/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { cn } from "@capp/ui/lib/utils";
import { Pencil, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Chips, Nothing, row } from "./bookkeeping.tsx";

type Entry = { id: string; code: string; name: string; active: boolean };

/** A short list of records known by a code and a name (boats, courses), each edited in a dialog. */
export function Catalog<T extends Entry>({
  title,
  items,
  hint,
  canManage,
  children,
}: {
  title: string;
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
    <div className="grid gap-3">
      {canManage && (
        <div>
          <Button variant="outline" onClick={() => setEditing({})}>
            <Plus aria-hidden /> {m.dir_catalog_add()}
          </Button>
        </div>
      )}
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
                    aria-label={m.bk_draft_edit()}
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
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          {editing && children(editing.item, close)}
        </DialogContent>
      </Dialog>
    </div>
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
