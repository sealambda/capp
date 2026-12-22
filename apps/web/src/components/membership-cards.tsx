import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button, buttonVariants } from "@capp/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Input } from "@capp/ui/components/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, showError } from "~/components/bookkeeping.tsx";
import { cardDisplayName } from "~/components/membership.tsx";
import { type CardCatalogItem, matchSearch } from "~/components/membership-review.tsx";
import { client, orpc } from "~/lib/orpc.ts";

export function PendingPaymentTab({
  orgSlug,
  cardTypes,
  search,
}: {
  orgSlug: string;
  cardTypes: readonly CardCatalogItem[];
  search: string;
}) {
  const { data: cards } = useQuery(orpc.memberships.listPendingPayment.queryOptions({ input: { orgSlug } }));

  const groups = new Map<
    string,
    {
      partyId: string;
      partyDisplayName: string;
      partyEmail: string | null;
      seasonYear: number;
      cards: NonNullable<typeof cards>;
    }
  >();
  for (const card of cards ?? []) {
    const key = `${card.partyId}:${card.seasonYear}`;
    const existing = groups.get(key);
    if (existing) existing.cards.push(card);
    else {
      groups.set(key, {
        partyId: card.partyId,
        partyDisplayName: card.partyDisplayName,
        partyEmail: card.partyEmail,
        seasonYear: card.seasonYear,
        cards: [card],
      });
    }
  }

  const filtered = [...groups.values()].filter((group) =>
    matchSearch(
      search,
      group.partyDisplayName,
      group.partyEmail,
      ...group.cards.map((c) => cardDisplayName(c.cardType, cardTypes)),
    ),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{m.mem_tab_pending()}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <Nothing>{m.mem_empty_pending()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {filtered.map((group) => {
              const names = group.cards.map((c) => cardDisplayName(c.cardType, cardTypes));
              const first = group.cards[0];
              return (
                <li key={`${group.partyId}:${group.seasonYear}`}>
                  <Item variant="outline">
                    <ItemContent>
                      <ItemTitle className="flex flex-wrap items-center gap-2">
                        <Link
                          to="/org/$orgSlug/directory/$partyId"
                          params={{ orgSlug, partyId: group.partyId }}
                          className="underline-offset-4 hover:underline"
                        >
                          {group.partyDisplayName}
                        </Link>
                        {names.map((name) => (
                          <Badge key={name} variant="secondary">
                            {name} · {group.seasonYear}
                          </Badge>
                        ))}
                      </ItemTitle>
                      {first && (
                        <ItemDescription>
                          {m.portal_card_valid_range({
                            from: formatDay(first.validFrom),
                            to: formatDay(first.validTo),
                          })}
                          {group.partyEmail ? ` · ${group.partyEmail}` : ""}
                        </ItemDescription>
                      )}
                    </ItemContent>
                    <ItemActions>
                      <Link
                        to="/org/$orgSlug/bookkeeping/new/$recipeId"
                        params={{ orgSlug, recipeId: "member_payment" }}
                        search={{ party: group.partyId }}
                        className={buttonVariants({ size: "sm", variant: "outline" })}
                      >
                        {m.mem_record_payment()}
                      </Link>
                    </ItemActions>
                  </Item>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function FederationCardsTab({
  orgSlug,
  cardTypes,
  search,
}: {
  orgSlug: string;
  cardTypes: readonly CardCatalogItem[];
  search: string;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"to_issue" | "issued" | "all">("to_issue");
  const options = orpc.memberships.listFederationCards.queryOptions({ input: { orgSlug, status } });
  const { data: cards } = useQuery(options);
  const [numbers, setNumbers] = useState<Record<string, string>>({});

  const issue = useMutation({
    mutationFn: (params: { membershipId: string; externalCardNumber: string }) =>
      client.memberships.markCardIssued({ orgSlug, ...params }),
    onError: showError,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.memberships.listFederationCards.key() });
      toast.success(m.mem_card_issued_toast());
    },
  });

  const filtered = (cards ?? []).filter((card) =>
    matchSearch(
      search,
      card.partyDisplayName,
      card.partyEmail,
      card.partyTaxCode,
      cardDisplayName(card.cardType, cardTypes),
      card.externalCardNumber,
    ),
  );

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>
          <h2>{m.mem_tab_federation()}</h2>
        </CardTitle>
        <NativeSelect
          aria-label={m.mem_tab_federation()}
          value={status}
          onChange={(e) => setStatus(e.target.value as "to_issue" | "issued" | "all")}
          className="w-40"
        >
          <NativeSelectOption value="to_issue">{m.mem_status_to_issue()}</NativeSelectOption>
          <NativeSelectOption value="issued">{m.mem_status_issued()}</NativeSelectOption>
          <NativeSelectOption value="all">{m.dir_filter_any()}</NativeSelectOption>
        </NativeSelect>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <Nothing>{m.mem_empty_federation()}</Nothing>
        ) : (
          <ul className="grid gap-2">
            {filtered.map((card) => {
              const cardName = cardDisplayName(card.cardType, cardTypes);
              return (
                <li key={card.id}>
                  <Item variant="outline">
                    <ItemContent>
                      <ItemTitle className="flex flex-wrap items-center gap-2">
                        <Link
                          to="/org/$orgSlug/directory/$partyId"
                          params={{ orgSlug, partyId: card.partyId }}
                          className="underline-offset-4 hover:underline"
                        >
                          {card.partyDisplayName}
                        </Link>
                        <Badge variant="secondary">
                          {cardName} · {card.seasonYear}
                        </Badge>
                      </ItemTitle>
                      <ItemDescription>
                        {card.partyTaxCode ?? card.partyEmail ?? "—"} ·{" "}
                        {m.portal_card_valid_range({
                          from: formatDay(card.validFrom),
                          to: formatDay(card.validTo),
                        })}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="flex flex-wrap items-center gap-2">
                      <Input
                        aria-label={m.mem_card_number_for({ name: card.partyDisplayName, card: cardName })}
                        placeholder={m.mem_card_number()}
                        value={numbers[card.id] ?? card.externalCardNumber ?? ""}
                        onChange={(e) => setNumbers((cur) => ({ ...cur, [card.id]: e.target.value }))}
                        className="w-40"
                      />
                      <Button
                        size="sm"
                        disabled={!(numbers[card.id] ?? card.externalCardNumber)?.trim() || issue.isPending}
                        onClick={() =>
                          void issue.mutate({
                            membershipId: card.id,
                            externalCardNumber: (numbers[card.id] ?? card.externalCardNumber ?? "").trim(),
                          })
                        }
                      >
                        {m.mem_mark_issued()}
                      </Button>
                    </ItemActions>
                  </Item>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
