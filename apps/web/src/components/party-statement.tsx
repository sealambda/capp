import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { Item } from "@capp/ui/components/item";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Figure, OpenItemLine, OperationList, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { InstructorCard } from "~/components/directory.tsx";
import { Line, lines, queries, Section, type Statement } from "~/components/party-section.tsx";
import { allocateInOrder } from "~/lib/money.ts";
import { client } from "~/lib/orpc.ts";

/** What an open item is, in words: the books know it by the account it sits on. */
const RECEIVABLE_KIND: Record<string, () => string> = { "1210": m.dir_receivable_commercial };

const PAYABLE_KIND: Record<string, () => string> = {
  "2010": m.dir_payable_instructor,
  "2020": m.dir_payable_supplier,
  "2040": m.dir_payable_federation,
};

export function StatementTab({
  orgSlug,
  statement,
  officer,
}: {
  orgSlug: string;
  statement: Statement;
  officer: boolean;
}) {
  const refresh = useRefreshBooks();
  const { data: history } = useSuspenseQuery(queries(orgSlug, statement.party.id).history);
  const [extra, setExtra] = useState<typeof history>([]);
  const [hasMore, setHasMore] = useState(history.length === 30);
  const [loadingMore, setLoadingMore] = useState(false);
  const items = [...history, ...extra];
  const loadMore = async () => {
    const last = items.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const page = await client.bookkeeping.listOperations({
        orgSlug,
        partyId: statement.party.id,
        limit: 30,
        cursor: `${last.occurredOn}~${last.id}`,
      });
      setExtra((cur) => [...cur, ...page]);
      setHasMore(page.length === 30);
    } catch (error) {
      showError(error);
    } finally {
      setLoadingMore(false);
    }
  };
  const { summary, receivables, payables, instructor } = statement;
  const credit = receivables.unallocatedCreditCents;
  // One key until it goes through: tapping again after a lost answer finds the credit applied.
  const creditKey = useRef(crypto.randomUUID());
  // Credit already on the books goes onto the oldest charges first: no money moves.
  const applyCredit = useMutation({
    mutationFn: () =>
      client.bookkeeping.applyCredit({
        orgSlug,
        partyId: statement.party.id,
        allocations: allocateInOrder(
          receivables.openItems.map((item) => ({ openItemId: item.id, amountCents: item.openCents })),
          credit,
        ),
        idempotencyKey: creditKey.current,
      }),
    onError: showError,
    onSuccess: async () => {
      creditKey.current = crypto.randomUUID();
      await refresh();
      toast.success(m.bk_credit_applied());
    },
  });

  return (
    <>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Figure
          label={m.dir_col_owes_us()}
          value={formatCents(summary.receivableDueCents)}
          due={summary.receivableDueCents > 0}
        />
        <Figure label={m.dir_col_we_owe()} value={formatCents(summary.payableDueCents)} />
        <Figure
          label={m.dir_col_net()}
          value={formatCents(summary.netPositionCents)}
          due={summary.netPositionCents > 0}
        />
        {summary.depositsHeldCents > 0 && (
          <Figure label={m.dir_deposits()} value={formatCents(summary.depositsHeldCents)} />
        )}
      </div>

      {receivables.openItems.length > 0 && (
        <Section title={m.dir_open_receivables()}>
          <ItemList items={receivables.openItems} kinds={RECEIVABLE_KIND} />
          {credit > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">{m.bk_credit_available({ amount: formatCents(credit) })}</p>
              {officer && (
                <Button variant="outline" disabled={applyCredit.isPending} onClick={() => applyCredit.mutate()}>
                  {m.bk_apply_credit()}
                </Button>
              )}
            </div>
          )}
        </Section>
      )}

      {payables.openItems.length > 0 && (
        <Section title={m.dir_open_payables()}>
          <ItemList items={payables.openItems} kinds={PAYABLE_KIND} />
        </Section>
      )}

      {instructor && (
        <Section title={m.bk_reimbursements()}>
          <InstructorCard instructor={instructor} />
        </Section>
      )}

      {statement.deposits.length > 0 && (
        <Section title={m.dir_deposits()}>
          <ul className={lines}>
            {statement.deposits.map((deposit) => (
              <Line key={deposit.boatId ?? "none"} title={deposit.boatName ?? "—"}>
                <span className="tabular-nums">{formatCents(deposit.heldCents)}</span>
              </Line>
            ))}
          </ul>
        </Section>
      )}

      <Section title={m.bk_history()}>
        <OperationList orgSlug={orgSlug} operations={items} empty={m.bk_recent_empty()} />
        {hasMore && (
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {m.books_more()}
          </Button>
        )}
      </Section>
    </>
  );
}

function ItemList({
  items,
  kinds,
}: {
  items: Statement["receivables"]["openItems"];
  kinds: Record<string, () => string>;
}) {
  return (
    <ul className={lines}>
      {items.map((item) => (
        <li key={item.id}>
          <Item variant="outline" className="text-sm">
            <OpenItemLine item={item} />
            {(kinds[item.controlAccountCode] || item.dueDate) && (
              <span className="flex basis-full flex-wrap items-center gap-1">
                {kinds[item.controlAccountCode] && (
                  <Badge variant="outline">{kinds[item.controlAccountCode]?.()}</Badge>
                )}
                {item.dueDate && (
                  <span className="text-muted-foreground text-xs">
                    {m.dir_due_on({ date: formatDay(item.dueDate) })}
                  </span>
                )}
              </span>
            )}
          </Item>
        </li>
      ))}
    </ul>
  );
}
