import { formatCents, formatDay, priceLabel, priceUseLabel } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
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
import { byText, columnsOf, DataTable } from "~/components/data-table.tsx";
import { cardDisplayName } from "~/components/membership.tsx";
import type { Price } from "~/lib/courses.ts";
import { isRetired, useOf } from "~/lib/prices.ts";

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
            <div className="flex min-h-10 flex-col justify-center whitespace-normal px-2 py-1">
              <span className="font-medium">{row.original.name}</span>
            </div>
          ),
        }),
        column.display({
          id: "use",
          header: () => m.bk_prices_col_use(),
          cell: ({ row: { original } }) => {
            const { cardType, ...conditions } = original.conditions;
            return [
              priceUseLabel(useOf(original) ?? "other"),
              priceLabel(cardType ? { cardType: cardDisplayName(cardType, cardTypes), ...conditions } : conditions),
            ]
              .filter(Boolean)
              .join(" · ");
          },
        }),
        column.accessor("grossAmountCents", {
          header: () => m.bk_field_amount(),
          meta: { numeric: true },
          cell: ({ row }) => (
            <div className="flex flex-col items-end">
              <span className="whitespace-nowrap tabular-nums">{formatCents(row.original.grossAmountCents)}</span>
              {row.original.shares.length > 0 && (
                <span className="whitespace-normal text-muted-foreground text-xs tabular-nums">
                  {row.original.shares.map((share) => `${share.name} ${formatCents(share.amountCents)}`).join(" · ")}
                </span>
              )}
            </div>
          ),
        }),
        column.accessor("validFrom", {
          header: () => m.bk_prices_col_from(),
          cell: (context) => <span className="whitespace-nowrap">{formatDay(context.getValue())}</span>,
        }),
        // Only while the retired ones are shown is there anything to say here.
        ...(prices.some((price) => price.retiredOn)
          ? [
              column.accessor("retiredOn", {
                header: () => m.bk_prices_col_retired(),
                cell: (context) => {
                  const retiredOn = context.getValue();
                  return retiredOn && <span className="whitespace-nowrap">{formatDay(retiredOn)}</span>;
                },
              }),
            ]
          : []),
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
    [prices, cardTypes, onCopy, onEdit, onDelete],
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
