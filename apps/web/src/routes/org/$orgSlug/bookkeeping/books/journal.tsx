import { booksFilter } from "@capp/api/schemas";
import { formatDay, summarizeOperation } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Card } from "@capp/ui/components/card";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@capp/ui/components/table";
import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { Nothing, RouteError, row } from "~/components/bookkeeping.tsx";
import { booksInput, booksOnly, cell, num } from "~/components/books.tsx";
import { orpc } from "~/lib/orpc.ts";
import { pageTitle } from "~/lib/page-title.ts";

// Libro giornale: every entry of the period with its postings, newest first, 50 at a time.

const searchSchema = booksFilter.extend({ q: z.string().max(120).optional() });
type Search = z.infer<typeof searchSchema>;

const query = (orgSlug: string, search: Search) =>
  orpc.bookkeeping.books.journal.infiniteOptions({
    input: (cursor: string | undefined) => ({ ...booksInput(orgSlug, search), q: search.q, cursor }),
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });

export const Route = createFileRoute("/org/$orgSlug/bookkeeping/books/journal")({
  head: () => pageTitle(m.books_journal()),
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ ...booksOnly(search), q: search.q }),
  loader: ({ context: { queryClient }, params: { orgSlug }, deps }) =>
    queryClient.ensureInfiniteQueryData(query(orgSlug, deps)),
  errorComponent: RouteError,
  component: JournalPage,
});

function JournalPage() {
  const { orgSlug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const journal = useSuspenseInfiniteQuery(query(orgSlug, search));
  const entries = journal.data.pages.flatMap((page) => page.entries);

  return (
    <>
      <Input
        type="search"
        aria-label={m.books_journal_search()}
        placeholder={m.books_journal_search()}
        defaultValue={search.q ?? ""}
        onChange={(event) =>
          void navigate({ search: (current) => ({ ...current, q: event.target.value || undefined }), replace: true })
        }
      />
      {entries.length === 0 && <Nothing>{m.bk_report_empty()}</Nothing>}
      <ol className="grid grid-cols-1 gap-3">
        {entries.map((entry) => (
          <li key={entry.id}>
            <Card className="gap-0 py-0">
              <Item
                className="rounded-none"
                render={
                  <Link to="/org/$orgSlug/bookkeeping/operations/$opId" params={{ orgSlug, opId: entry.operationId }} />
                }
              >
                <ItemContent>
                  <ItemTitle className={row}>{summarizeOperation(entry.summary)}</ItemTitle>
                  <ItemDescription className="tabular-nums">
                    {formatDay(entry.entryDate)} · {entry.number}
                  </ItemDescription>
                </ItemContent>
                {entry.isReversal && (
                  <ItemActions>
                    <Badge variant="destructive">{m.bk_status_voided()}</Badge>
                  </ItemActions>
                )}
              </Item>
              <div className="border-t">
                {/* Fixed widths, so that debits and credits line up from one entry to the next. */}
                <Table className="sm:table-fixed">
                  <colgroup>
                    <col />
                    <col />
                    <col className="sm:w-28" />
                    <col className="sm:w-28" />
                  </colgroup>
                  <TableHeader className="sr-only">
                    <TableRow>
                      <TableHead scope="col">{m.books_account()}</TableHead>
                      <TableHead scope="col">{m.books_party()}</TableHead>
                      <TableHead scope="col">{m.books_debit()}</TableHead>
                      <TableHead scope="col">{m.books_credit()}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {entry.postings.map((posting) => (
                      <TableRow key={posting.id}>
                        <TableCell className="whitespace-normal">
                          <Link
                            to="/org/$orgSlug/bookkeeping/books/accounts/$code"
                            params={{ orgSlug, code: posting.accountCode }}
                            search={booksOnly(search)}
                            className="hover:underline"
                          >
                            <span className="text-muted-foreground tabular-nums">{posting.accountCode}</span>{" "}
                            {posting.accountName}
                          </Link>
                        </TableCell>
                        <TableCell className="whitespace-normal text-muted-foreground">
                          {[posting.partyName, posting.boatName, posting.courseName, posting.externalRef]
                            .filter(Boolean)
                            .join(" · ")}
                        </TableCell>
                        <TableCell className={num}>{cell(Math.max(0, posting.amountCents))}</TableCell>
                        <TableCell className={num}>{cell(Math.max(0, -posting.amountCents))}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Card>
          </li>
        ))}
      </ol>
      {journal.hasNextPage && (
        <Button variant="outline" disabled={journal.isFetchingNextPage} onClick={() => void journal.fetchNextPage()}>
          {m.books_more()}
        </Button>
      )}
    </>
  );
}
