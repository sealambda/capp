import type { AppRouterClient } from "@capp/api";
import { formatCents, formatDay, priceLabel } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@capp/ui/components/dropdown-menu";
import { cn } from "@capp/ui/lib/utils";
import { CopyPlus, EllipsisVertical, Pencil, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { today } from "~/components/bookkeeping.tsx";
import { byText, columnsOf, DataTable } from "~/components/data-table.tsx";
import { cardDisplayName } from "~/components/membership.tsx";

export type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];

export const isRetired = (price: Price) => price.retiredOn !== null && price.retiredOn <= today();

const column = columnsOf<Price>();

export function PriceTable({
  prices,
  cardTypes,
  onCopy,
  onEdit,
  onDelete,
}: {
  prices: Price[];
  cardTypes: { code: string; name: string }[];
  onCopy: ((price: Price) => void) | undefined;
  onEdit: ((price: Price) => void) | undefined;
  onDelete: ((price: Price) => void) | undefined;
}) {
  const columns = useMemo(
    () =>
      column.columns([
        column.accessor("name", {
          header: () => m.bk_prices_col_name(),
          sortFn: byText,
          cell: ({ row }) => (
            <div className="flex min-h-10 flex-col justify-center px-2 py-1">
              <span className="font-medium">{row.original.name}</span>
              <span className="text-muted-foreground text-xs">{row.original.code}</span>
            </div>
          ),
        }),
        column.accessor("grossAmountCents", {
          header: () => m.bk_field_amount(),
          meta: { numeric: true },
          cell: ({ row }) => (
            <div className="flex flex-col items-end">
              <span className="tabular-nums">{formatCents(row.original.grossAmountCents)}</span>
              {row.original.shares.length > 0 && (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {row.original.shares.map((share) => `${share.name} ${formatCents(share.amountCents)}`).join(" · ")}
                </span>
              )}
            </div>
          ),
        }),
        column.accessor("validFrom", {
          header: () => m.bk_prices_col_from(),
          cell: (context) => formatDay(context.getValue()),
        }),
        column.accessor("retiredOn", {
          header: () => m.bk_prices_col_retired(),
          cell: (context) => {
            const retiredOn = context.getValue();
            return retiredOn ? formatDay(retiredOn) : "";
          },
        }),
        column.display({
          id: "conditions",
          header: () => m.bk_prices_col_conditions(),
          cell: ({ row: { original } }) => {
            const { cardType, ...conditions } = original.conditions;
            return priceLabel(
              cardType ? { cardType: cardDisplayName(cardType, cardTypes), ...conditions } : conditions,
            );
          },
        }),
        column.display({
          id: "tags",
          header: () => m.bk_prices_col_tags(),
          cell: ({ row }) => (
            <span className="flex flex-wrap gap-1">
              {row.original.tags.map((tag) => (
                <Badge key={tag} variant="outline">
                  {tag}
                </Badge>
              ))}
            </span>
          ),
        }),
        ...(onCopy && onEdit && onDelete
          ? [
              column.display({
                id: "actions",
                header: () => <span className="sr-only">{m.bk_draft_edit()}</span>,
                cell: ({ row }) => (
                  // One menu a row, its actions in words: three icons a row made a wall of buttons.
                  <span className="flex justify-end">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={m.bk_prices_actions({ name: row.original.name })}
                          />
                        }
                      >
                        <EllipsisVertical aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => onEdit(row.original)}>
                          <Pencil aria-hidden /> {m.bk_draft_edit()}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onCopy(row.original)}>
                          <CopyPlus aria-hidden /> {m.bk_prices_duplicate()}
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => onDelete(row.original)}>
                          <Trash2 aria-hidden /> {m.bk_prices_remove()}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                ),
              }),
            ]
          : []),
      ]),
    [cardTypes, onCopy, onEdit, onDelete],
  );
  return (
    <DataTable
      columns={columns}
      data={prices}
      rowId={(price) => price.code}
      rowClassName={(price) => cn(isRetired(price) && "text-muted-foreground")}
    />
  );
}
