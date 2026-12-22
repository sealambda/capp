import { env } from "cloudflare:workers";
import { type AppRouterClient, appRouter } from "@capp/api";
import { createRouterClient } from "@orpc/server";
import { createAppContext } from "~/server/context.ts";
import { sessionCookie } from "./session.ts";

// Helpers for the bookkeeping suites: clients that sign in like a browser, and raw SQL reads of
// the ledger, so assertions look at what is in D1 and not at what the API says is there.

export const acme = { orgSlug: "acme" } as const;
export const key = () => crypto.randomUUID();

export async function signIn(email: string): Promise<AppRouterClient> {
  const cookie = await sessionCookie(email);
  return createRouterClient(appRouter, { context: () => createAppContext(new Headers({ cookie })) });
}

type Value = string | number | null;
export const rows = async <T = Record<string, Value>>(sql: string, ...params: Value[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...params)
      .all<T>()
  ).results;
export const scalar = async (sql: string, ...params: Value[]) =>
  Object.values((await rows(sql, ...params))[0] ?? {})[0];

/** `[account code, signed cents]` of an operation's own entry (not its reversal), in posting order. */
export const postings = async (operationId: string) =>
  (
    await rows<{ code: string; amount: number }>(
      `select a.code, p.amount_cents as amount from bk_postings p
       join bk_journal_entries j on j.id = p.journal_entry_id
       join bk_accounts a on a.id = p.account_id
       where j.source_operation_id = ? and j.reverses_entry_id is null order by p.rowid`,
      operationId,
    )
  ).map((row) => [row.code, row.amount]);

/** Ledger balance of the accounts with those codes in Acme, optionally for one party. */
export const balance = async (codes: string[], partyId: string | null = null) =>
  Number(
    await scalar(
      `select coalesce(sum(p.amount_cents), 0) from bk_postings p
       join bk_journal_entries j on j.id = p.journal_entry_id and j.status = 'posted'
       join bk_accounts a on a.id = p.account_id
       where p.organization_id = 'org_acme' and a.code in (${codes.map(() => "?").join(", ")})
         and (? is null or p.party_id = ?)`,
      ...codes,
      partyId,
      partyId,
    ),
  );
export const liquid = () => balance(["1000", "1010", "1030"]);

/** `[description, original, open]` of a party's open items that are not voided, oldest first. */
export const openItems = async (partyId: string) =>
  (
    await rows<{ description: string; original: number; open: number }>(
      `select i.description, i.original_amount_cents as original,
         i.original_amount_cents - coalesce((select sum(l.amount_cents) from bk_allocations l
           where l.open_item_id = i.id and l.status = 'active'), 0) as open
       from bk_open_items i where i.party_id = ? and i.status != 'voided' order by i.item_date, i.rowid`,
      partyId,
    )
  ).map((row) => [row.description, row.original, row.open]);

export function createActors(owner: AppRouterClient) {
  const person = async (
    displayName: string,
    extra: { taxCode?: string; birthDate?: string; tags?: ("instructor" | "customer" | "supplier")[] } = {},
  ) =>
    (
      await owner.directory.createParty({
        idempotencyKey: key(),
        ...acme,
        kind: "person",
        displayName,
        tags: [],
        ...extra,
      })
    ).id;
  return {
    /** Someone the school knows but who holds no membership card: a commercial customer. */
    person,
    /** A member for that season, without the card's charge cluttering their statement. */
    async member(displayName: string, seasonYear = 2026, extra: Parameters<typeof person>[1] = {}) {
      const id = await person(displayName, extra);
      await env.DB.prepare(
        `insert into dir_memberships (id, organization_id, party_id, season_year, card_type, valid_from, valid_to, grace_until, created_at)
         values (?, 'org_acme', ?, ?, 'UISP', ?, ?, ?, 0)`,
      )
        .bind(`mem_${key()}`, id, seasonYear, `${seasonYear}-01-01`, `${seasonYear}-12-31`, `${seasonYear}-12-31`)
        .run();
      return id;
    },
    /** Records an operation and returns it; fails the test if it was not posted. */
    async post(recipeId: string, input: Record<string, unknown>, client: AppRouterClient = owner) {
      const { operation } = await client.bookkeeping.submitOperation({
        ...acme,
        recipeId,
        input,
        idempotencyKey: key(),
      });
      if (operation.status !== "posted") throw new Error(`${recipeId} was saved as ${operation.status}`);
      return operation;
    },
  };
}
