import { Button } from "@capp/ui/components/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@capp/ui/components/table";
import { cn } from "@capp/ui/lib/utils";
import {
  createColumnHelper,
  createSortedRowModel,
  metaHelper,
  type RowData,
  rowSortingFeature,
  type TableOptions,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { num, rowLink, TableCard } from "./books.tsx";

// A table of records the reader may reorder (people, open items): a heading sorts by its column.
// A report whose order means something (a statement, a ledger) is a `BooksTable` instead.

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  /** `numeric`: figures, set against the end of the cell. */
  columnMeta: metaHelper<{ numeric?: boolean }>(),
});

/** The column builders for rows of `T`: `const column = columnsOf<Party>()`. */
export const columnsOf = <T extends RowData>() => createColumnHelper<typeof features, T>();

type Valued = { getValue: (columnId: string) => unknown };

/** Sorts text in the reader's alphabet, so an accented letter stays with its letter. */
export const byText = (a: Valued, b: Valued, columnId: string) =>
  String(a.getValue(columnId) ?? "").localeCompare(String(b.getValue(columnId) ?? ""));

export function DataTable<T extends RowData>({
  caption,
  columns,
  data,
  rowId,
  rowClassName,
}: {
  caption?: string;
  /** The first column names the row. Build them once (`useMemo`): a new array re-sorts on every render. */
  columns: TableOptions<typeof features, T>["columns"];
  data: T[];
  rowId: (row: T) => string;
  rowClassName?: (row: T) => string | undefined;
}) {
  // shortcut: the sort order lives in this component, not the URL; move it to the route's search if a sorted view must be linkable.
  const table = useTable({ features, columns, data, getRowId: rowId });
  return (
    <TableCard title={caption}>
      {(titleId) => (
        <Table aria-labelledby={titleId}>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  const numeric = header.column.columnDef.meta?.numeric;
                  const Arrow = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ChevronsUpDown;
                  return (
                    <TableHead
                      key={header.id}
                      scope="col"
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={cn(numeric && num)}
                    >
                      {header.column.getCanSort() ? (
                        <Button
                          variant="ghost"
                          className={cn(numeric ? "-me-2" : "-ms-2")}
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          <table.FlexRender header={header} />
                          <Arrow aria-hidden data-icon="inline-end" className={cn(!sorted && "opacity-60")} />
                        </Button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow key={row.id} className={rowClassName?.(row.original)}>
                {row.getAllCells().map((cell, index) =>
                  index === 0 ? (
                    // The first column names the row, and its cell fills the heading so all of it can be tapped.
                    <TableHead key={cell.id} scope="row" className={rowLink}>
                      <table.FlexRender cell={cell} />
                    </TableHead>
                  ) : (
                    <TableCell
                      key={cell.id}
                      className={cn(cell.column.columnDef.meta?.numeric ? num : "whitespace-normal")}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ),
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </TableCard>
  );
}
