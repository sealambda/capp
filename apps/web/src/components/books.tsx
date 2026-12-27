import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Card, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Table, TableBody, TableFooter, TableHead, TableHeader, TableRow } from "@capp/ui/components/table";
import { cn } from "@capp/ui/lib/utils";
import { type ReactNode, useId } from "react";

// Pieces of the books (`/bookkeeping/books/*`): the one place where account codes, debits and
// credits are shown, for the treasurer and the accountant.

/** The filters every view of the books shares, as they sit in the URL. */
export type BooksSearch = {
  year?: number | undefined;
  from?: string | undefined;
  to?: string | undefined;
  fiscalNature?: "institutional" | "commercial" | undefined;
  boatId?: string | undefined;
  courseId?: string | undefined;
  partyId?: string | undefined;
};

/** The shared filters alone, without what one view adds (the journal's search). */
export const booksOnly = ({ year, from, to, fiscalNature, boatId, courseId, partyId }: BooksSearch): BooksSearch => ({
  year,
  from,
  to,
  fiscalNature,
  boatId,
  courseId,
  partyId,
});

/** The filters as procedure input. */
export const booksInput = (orgSlug: string, search: BooksSearch) => ({ orgSlug, ...booksOnly(search) });

/** Cents in a table cell: blank for zero, so the figures that matter stand out. */
export const cell = (cents: number) => (cents ? formatCents(cents) : "");

/** A cell of figures: set against the end, digits aligned. */
export const num = "text-end tabular-nums";

/** A row's own heading (its account, its item): a heading to a screen reader, set like the cells beside it, and wrapped so
 * that on a phone the figures stay in view. */
export const rowHead = "font-normal whitespace-normal";

/** The same, around a link that fills the cell, so that all of it can be tapped. */
export const rowLink = "h-auto p-0 font-normal whitespace-normal";

/** A titled card holding a table, which the title names. */
export function TableCard({
  title,
  children,
}: {
  title?: string | undefined;
  /** Given the id of the title, for the table's `aria-labelledby`. */
  children: (titleId: string | undefined) => ReactNode;
}) {
  const id = useId();
  return (
    <Card className={cn("gap-0 pb-0", !title && "pt-0")}>
      {title && (
        <CardHeader className="border-b">
          <CardTitle id={id}>{title}</CardTitle>
        </CardHeader>
      )}
      {children(title ? id : undefined)}
    </Card>
  );
}

/** A report table with its heading row: the rows are `TableRow`s, in the order the report gives them. */
export function BooksTable({
  caption,
  columns,
  children,
  footer,
}: {
  caption?: string;
  /** `[label, numeric]` per column. */
  columns: [string, boolean][];
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <TableCard title={caption}>
      {(titleId) => (
        <Table aria-labelledby={titleId}>
          <TableHeader>
            <TableRow>
              {columns.map(([label, numeric]) => (
                // A set width, so that figures line up between tables on one page; twelve months have no room for it.
                <TableHead
                  key={label}
                  scope="col"
                  className={cn(numeric && num, numeric && columns.length < 6 && "lg:w-36")}
                >
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>{children}</TableBody>
          {footer && <TableFooter>{footer}</TableFooter>}
        </Table>
      )}
    </TableCard>
  );
}

/** Whether the two sides meet: they always should, so a mismatch is said loudly. */
export function BalancedBadge({ balanced }: { balanced: boolean }) {
  return balanced ? (
    <Badge variant="secondary">{m.books_balanced()}</Badge>
  ) : (
    <Badge variant="destructive">{m.books_unbalanced()}</Badge>
  );
}
