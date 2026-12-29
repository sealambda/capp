# Architecture

capp is a multi-tenant TypeScript monorepo. It runs on Cloudflare Workers (D1, R2, Email Sending)
today. Business logic never imports anything from Cloudflare, so the same core can later sit behind
a REST API, an MCP server, a mobile client or a Node/Docker deployment.

## Packages

```mermaid
graph TD
  web["apps/web<br/>TanStack Start + Workers adapters"] --> api
  web --> auth
  web --> ui["packages/ui<br/>shadcn/ui + tokens"]
  web --> core
  web --> config
  web --> i18n
  api["packages/api<br/>oRPC router, middleware, OpenAPI"] --> auth
  api --> i18n
  api --> core
  api --> db
  api --> config
  auth["packages/auth<br/>Better Auth factory"] --> core
  auth --> db
  auth --> config
  auth --> i18n
  i18n["packages/i18n<br/>messages, formatters, emails"] --> core
  core["packages/core<br/>services, RBAC, errors, ports"] --> db
  db["packages/db<br/>Drizzle schema, migrations, tenant repo"]
  config["packages/config<br/>tsconfig, env, logger"]
```

| Package    | Owns                                                                               | Must not                                                |
| ---------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `config`   | Base tsconfigs, `parseEnv(rawEnv)`, JSON logger with redaction                     | Read env at module top level                            |
| `db`       | Drizzle SQLite schema, SQL migrations, `createTenantDb`, seed                      | Know about HTTP or auth sessions                        |
| `core`     | Domain services, `can()`/`authorize()`, typed errors, port interfaces              | Import Drizzle query builders, oRPC or any platform API |
| `i18n`     | Message catalogs, compiled Paraglide output, formatters, localized emails          | Be imported by `core`                                   |
| `auth`     | `createAuth({ db, env, email, storage, waitUntil })` (Better Auth + organizations) | Hold module-level singletons                            |
| `api`      | oRPC procedures, auth/org middleware, RPC + OpenAPI handlers                       | Contain business rules or queries                       |
| `ui`       | shadcn/ui components, Tailwind tokens, `cn()`                                      | Know about the app or its data                          |
| `apps/web` | Routes, UI compositions, the Cloudflare runtime adapter                            | Depend on `@capp/db`                                    |

Boundaries are enforced by each `package.json`: a package can only import what it lists, `knip`
fails on unlisted or unused dependencies, and `apps/web` does not list `@capp/db`. The one thing
the app needs from it — the database driver — is re-exported by `@capp/api/runtime` for the
runtime entrypoint. Packages are consumed as TypeScript source (`exports` point at `src/`), so
there is no build step between them.

## A request, end to end

```
browser ── /api/rpc ──▶ routes/api/rpc/$.ts ── createAppContext(headers) ──▶ rpcHandler
SSR loader ─────────────────────────────────── createAppContext(headers) ──▶ router (in-process)
REST / mobile ─ /api/rest ─▶ routes/api/rest/$.ts ───────────────────────▶ openApiHandler
                                                                              │
   authedProcedure: session cookie → Identity { userId, scopes }             ▼
   orgProcedure:    orgSlug + member table → Actor { …, organizationId, role }
                    + tenantDb + tenantStorage (both pinned to the organization)
                                                                              │
   core service:    authorize(actor, action, resource) → tenantDb / storage  ▼
```

- **Transports are thin.** Route files build an `AppContext` and call a handler. Procedures
  (`packages/api/src/router.ts`) validate input and call one service method. Rules live in
  `packages/core`.
- **One contract.** The web app (RPC), SSR (direct call) and REST (`/api/rest`, spec at
  `/api/rest/openapi.json`) are all generated from the same router and Zod schemas.
- **Errors.** Services throw `UnauthorizedError`, `ForbiddenError`, `NotFoundError`,
  `ValidationError`, `ConflictError` or `TooManyRequestsError`. One middleware maps them to oRPC
  errors and HTTP statuses (401/403/404/400/409/429) and logs anything unexpected. The error's
  `message` is English, for logs and API consumers; the web app shows the translation of its `code`
  instead (see Localization).
- **Identity and organizations** (sign-in, members, invitations) are Better Auth's API, mounted at
  `/api/auth`. The settings page talks to it through `@capp/auth/client`.

## How Cloudflare is isolated

`packages/core/src/ports.ts` defines what the application needs from a runtime:

| Port                        | Cloudflare implementation             | Self-hosted candidate           |
| --------------------------- | ------------------------------------- | ------------------------------- |
| `Db` (Drizzle async SQLite) | D1 via `@capp/db/d1`                  | libSQL / better-sqlite3         |
| `StoragePort`               | R2 bucket                             | S3-compatible store, filesystem |
| `EmailPort`                 | Email Sending (`send_email` binding)  | SMTP, any provider              |
| `WaitUntilFn`               | `waitUntil` from `cloudflare:workers` | `promise.catch(log)`            |

The only files that mention Cloudflare are:

- `apps/web/src/server/runtime.ts` — adapts bindings to the ports, parses env per request.
- `apps/web/wrangler.jsonc`, `apps/web/vite.config.ts`, `apps/web/vitest.config.ts`.
- `packages/db/src/d1.ts` — the one-line D1 driver.

Durable Objects, Workflows and KV are deliberately unused: sessions and rate limits live in the
database, so nothing needs a Cloudflare-only stateful primitive.

## Multitenancy

- The tenant is in the URL (`/org/$orgSlug/...`) and in every org-scoped procedure input. Two tabs
  can show two organizations; nothing depends on an "active organization" cookie.
- `orgProcedure` resolves the slug against Better Auth's `member` table: unknown organization →
  404, not a member → 403.
- Services never receive the raw database or bucket. They get `createTenantDb(db, organizationId)`,
  whose every statement is filtered by `organizationId`, and `createTenantStorage(storage,
  organizationId)`, which prefixes every key with `org/<organizationId>/`.
- Tenant-owned tables carry `organizationId` (FK, cascade delete) and an `(organizationId, id)`
  index. `can()` additionally refuses any resource whose `organizationId` differs from the actor's.
- An owner deletes an organization from its settings (Better Auth's `/organization/delete`). One
  statement removes the `organization` row and, by cascade, every row that is its own, then its
  files go. The ledger's triggers let postings go only when their organization is already gone.
  Logins stay: a person may belong to other organizations.
- `apps/web/test/tenancy.test.ts` and the bookkeeping suites prove it against real D1: a member
  of `acme` gets 403 for anything in `globex`, and an id from another organization is a 404.

## Security

- **Headers** (`apps/web/src/server/headers.ts`, applied to every response): CSP, `nosniff`,
  `X-Frame-Options: DENY`, referrer and permissions policies, HSTS in production. Production
  scripts need the per-request nonce, which TanStack Start stamps on its hydration scripts. Dev
  relaxes `script-src` and `connect-src` for Vite's inline preamble and HMR socket.
- **Sessions**: Better Auth cookies are `HttpOnly`, `SameSite=Lax`, `Secure` in production.
  Rate limiting is on and stored in the `rate_limit` table.
- **The public join form** needs no login, so it is limited in the same table: 5 requests an hour per
  email address and 30 per network. What it receives is not trusted: merging a request into a person
  on file adds the applicant's email and phone as further contacts, preferred only where the person
  has none, and sends no portal invitation. Rejecting a request deletes the files that came with it.
- **RPC** requires the oRPC CSRF header; both transports cap the body at 10 MiB.
- **Logs** are JSON lines with a request id; `password`, `token`, `secret`, `authorization` and
  `cookie` values are redacted at any depth.

## Localization

One catalog, `packages/i18n/messages/<locale>.json`, is compiled by
[Paraglide JS](https://inlang.com/m/gerre34r/library-inlang-paraglideJs) into typed functions
(`m.sign_in()`, `m.invite_sent({ email })`). The web UI and the transactional emails both use them.
English (`en`) is the base locale; Italian (`it`) is the second one.

- **Which language.** The `PARAGLIDE_LOCALE` cookie, then the browser's `Accept-Language`, then
  English (`strategy: ["cookie", "preferredLanguage", "baseLocale"]` in
  `packages/i18n/paraglide.config.ts`). There is no locale in the URL: a link to
  `/org/acme/bookkeeping` opens in each teammate's own language.
- **Per user.** `user.locale` stores the choice. A new account gets the language of its sign-up
  request. The language switcher calls `user.updateLocale` and sets the cookie; signing in sets the
  cookie from the stored value, so the preference follows the user to a new browser.
- **Per request.** `apps/web/src/server.ts` wraps every request in `paraglideMiddleware`, which
  keeps the locale in `AsyncLocalStorage` (hence `nodejs_compat`). Concurrent requests in one
  isolate therefore never see each other's language. `main` in `wrangler.jsonc` must stay
  `./src/server.ts`: pointing it at TanStack Start's default entry skips the middleware. Do not set
  `disableAsyncLocalStorage`.
- **Outside a request.** Emails are built for their recipient, usually inside `waitUntil`, so
  `packages/i18n/src/emails.ts` requires `{ locale }`: the recipient's (`user.locale`, or the
  language they filled the join form in), else the language of whoever triggers it, else English. Any other background code must pass `{ locale }` to every message too.
- **Errors.** `packages/core` contains no translated text. It throws codes; `translateDomainError`
  in `packages/i18n/src/errors.ts` maps each code to a message, and its typecheck fails when a
  code has no translation. Form validation issues are translated by code in
  `apps/web/src/components/form.tsx`.
- **Formatting.** Timestamps are stored in UTC and formatted at render time with the `Intl`
  wrappers in `packages/i18n/src/format.ts`. Plurals are message variants.
- **Right-to-left.** `<html>` gets `lang` and `dir` from the locale, and components use Tailwind's
  logical utilities (`ms-*`, `pe-*`, `text-start`, `border-e`), so adding an RTL locale needs no
  layout work in the app's own components.

Public marketing pages may later need one URL per language for SEO. Add `"url"` in front of the
strategy with `urlPatterns` that match only those routes, and translate paths in `router.tsx` with
`rewrite: { input: ({ url }) => deLocalizeUrl(url), output: ({ url }) => localizeUrl(url) }`. Keep
`/org/...` and `/api/...` out of the patterns.

## Adding a domain vertical

Using the fleet (`flt_*`) as the template:

1. **Schema** — add the tables in `packages/db/src/schema/<name>.ts` with the columns of
   `schema/columns.ts` and an `(organizationId, id)` index, export them from `schema.ts`, then
   `pnpm db:generate`.
2. **Repository** — write `packages/db/src/tenant/<name>.ts` and add it to `createTenantDb` in
   `packages/db/src/tenant.ts`.
3. **Policy** — add actions to `POLICY` in `packages/core/src/rbac.ts` and extend the RBAC matrix
   test.
4. **Service** — write `packages/core/src/<name>.ts`: Zod input schemas plus a
   `create<Name>Service({ actor, … })` that calls `authorize` before every operation. Unit-test it
   with in-memory fakes.
5. **Procedures** — add `packages/api/src/routers/<name>.ts` on top of `orgProcedure`, with
   `.route()` metadata so it appears in the REST API, and mount it in `router.ts`.
6. **UI** — add `apps/web/src/routes/org/$orgSlug/<name>.tsx` using `orpc.<name>.*` query options.
7. **Tests** — add an integration test including the cross-tenant cases.

## Bookkeeping

A double-entry ledger that staff never see as one. The specification is in `docs/bookkeeping/`;
this is where each part of it lives.

| Layer                                    | What it holds                                                                                         |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `packages/db/src/schema/`                | `dir_*` (people, cards), `flt_*` (boats, boat log), `crs_*` (courses, enrolments), `bk_*` (ledger)    |
| `packages/db/migrations/000{1,2}_*.sql`  | Triggers: the invariants hold even for SQL that bypasses the application                              |
| `packages/db/src/tenant/`                | Tenant-scoped repositories; `commit` and `voidOperation` are one `db.batch` each                      |
| `packages/core/src/bookkeeping/`         | Primitives, recipes, compiler, statements, reports, receipts, the service                             |
| `packages/core/src/bookkeeping/books*`   | The books: trial balance, income statement, balance sheet, registers, aging (pure), and their service |
| `packages/core/src/bookkeeping/exports/` | `.xlsx` writer (OOXML + fflate), the accountant's workbook sheets, `.beancount` serializer            |
| `packages/core/src/directory/`           | The address book with balances, and staff dashboard access                                            |
| `packages/core/src/{fleet,courses}.ts`   | The boats and the courses: the ledger reads them through `FleetPort` and `CoursesPort`                |
| `packages/api/src/routers/`              | `directory`, `fleet`, `courses`, and `bookkeeping` (with `books` and `exports`) procedures            |
| `packages/i18n/src/bookkeeping.ts`       | Every word a person reads: recipe, field and option labels, one-sentence summaries                    |
| `apps/web/src/routes/…/bookkeeping/`     | Officers' dashboard, one generic form, inbox, printable receipt, the books (`books/*`)                |
| `apps/web/src/routes/…/directory/`       | The address book, a party's balance, details, cards and dashboard access                              |
| `apps/web/src/routes/…/me/`              | The personal area: home, courses, profile, payments, certificates                                     |
| `apps/web/src/routes/…/fleet.tsx`        | The boats: ours or chartered, and free tags (`courses.tsx` is its twin)                               |

How a tap becomes journal entries:

1. **A recipe** (`recipes/registry.ts`) is the fields a person fills in, which are data, and a
   function, `post(input, book)`, whose input is typed from those fields. It writes through the
   book (`recipes/book.ts`) in the club's words: `charge`, `receive`, `accrue`, `pay`, `net`,
   `reduce`, `transfer`, `opening`. The book looks up prices and open items and calls the primitives.
2. **The compiler** (`recipes/compiler.ts`) is pure: recipe + input + what the input refers to
   (parties, prices, open items) → postings, open items, allocations, a receipt, effects. It
   refuses whatever does not balance. `post` must stay pure too: no clock, no database.
3. **The service** (`service.ts`) authorizes, loads what the compiler needs, checks the rules
   that need the database, and hands the compiled operation to the repository.
4. **The repository** writes it as one `db.batch`: the entry is inserted as `staging`, its postings
   follow, and the flip to `posted` fires the balance trigger. Any failure rolls back all of it.

To add an operation, add a recipe to the registry, name its fields in `@capp/i18n`, and write its
golden scenario. The form, the validation schema and the API all derive from the recipe. To change one, edit it: what is posted never reads its recipe again, and a void mirrors the
stored postings. Raise its `version` when a saved draft would no longer mean the same: approving such
a draft fails with `DRAFT_OUTDATED` until someone opens it and saves it again.

Rules that are easy to break by accident:

- Money is integer cents; a posting is positive for a debit and negative for a credit.
- Nothing posted is ever updated or deleted. A correction is a void (a mirrored entry on the
  original date) followed by a new operation. The one exception is deleting the whole organization,
  which takes its books with it (see Multitenancy).
- Whatever adds to the books takes an `idempotencyKey`. The same key with the same payload returns
  the first result; with another payload it is a `409`. Approving or discarding a draft, voiding and
  closing a year need none: doing one of them twice changes nothing.
- Prices, membership card types (`mem_card_types`) and course variants
  (`crs_course_templates.variants_json`) live strictly in tenant data, never hardcoded in core or API schemas. Every new organization receives only its jurisdiction baseline
  (`seedOrganization`); club-specific starter data (`seedSailingStarterPack`) is opt-in. Each price
  has a `code` it keeps for good (unique, even once retired), a display name, free tags, the dates it
  is in force (`validFrom` up to the day before `retiredOn`) and optional conditions
  (`{"headcount":"2"}`). A recipe draws from a tag: it takes the price a price field picks (what an
  outing reimburses its instructor) if its conditions hold for the operation's facts
  (`{"role":"instructor"}`), or else the most specific one whose conditions they meet (headcount,
  role, card type). A course is the exception: `coursePrice` (`prices.ts`), for the server and the
  screens alike, takes the price linked to the chosen variant, else the course's own amount, else
  its linked price, whatever their tags. A course paid in two halves needs no code of its own: the first
  half is the course's price, the second is a variant, and the person is enrolled once for each. The
  outings a template includes are a count per person (`crs_outing_credits`), not money: the course fee is
  income when charged, and an outing taken from the count posts nothing for that person. A linked price that is not in force or whose conditions do
  not hold is refused, never swapped for another; anything else is an amount typed for that person,
  with its reason. The screens ask what a price is for (`PRICE_USES` in `prices.ts`) and set its tag, its
  one condition and its accounts from that; the code is made from the name. When an amount changes, an
  owner or admin (`bk:prices:manage`) creates a new price from scratch (against any active income/expense account) or cloned from an old
  one (optionally retiring it the day the new price starts); mistakes are corrected in place, or the
  price deleted. Staff and auditors read prices (`bk:prices:read`, Settings → Prices); operations carry the
  prices they were recorded at, so nothing already in the books moves.
- Who may post, who may only draft and who may approve is decided by the recipe's `category` and
  the `bk:*` rows of the policy. An agent (`channel: "mcp_agent"`) always drafts.
- `packages/core` holds no translated text. Summaries are language-neutral facts
  (`OperationSummary`) that `@capp/i18n` turns into a sentence; the API also sends that sentence
  in Italian as `summaryIt`, which is what the draft inbox shows. Receipts
  are the other exception, being legal documents issued in Italian.
- Correlated subqueries in the repositories spell out table names (`bk_open_items.id`): Drizzle
  drops the qualifier from `${table.column}` in single-table statements.

A party's balance is one computation, `computePartyStatement` (`statements.ts`), for members,
instructors, customers and suppliers alike: what they owe (receivables `1200` institutional, `1210`
commercial), what the club owes them (`2010`, `2020`, `2040`), deposits held (`2050`), and an
instructor's monthly reimbursement cap. The directory lists everyone with those balances from one
grouped sum per party and account (`sumPostingsByParty`), so the list and each statement tie out
to the ledger; the golden suite asserts it against raw SQL for every party. Account codes appear
only in the books (`/bookkeeping/books/*`); the directory and the dashboard name what an item is.

Staff access lives in the directory: inviting a person from their profile creates a Better Auth
invitation and a `dir_party_invitations` row; the `afterAcceptInvitation` hook in `packages/auth`
links the new login to the party. `StaffAccessPort` (`@capp/auth/staff-access`) is the only way the
directory reaches Better Auth. An admin grants up to member and auditor; the last owner can be
neither demoted nor removed (`LAST_OWNER`, 409); revoking removes the membership and keeps the
party and everything it recorded.

A login can also act for other people: a parent for their children. `dir_parties.user_id` says who a
login _is_ (at most one person per organization, and what outings and balances are owned by);
`dir_party_grants` says who else it acts for, in the personal area only. `listPeople` is the one
answer to "whose area may this login open", for the portal, the certificates and `me`. An officer
shares a person from their profile, and approving a minor's join request shares them with the
address on the form. An address new to the organization gets one invitation for all its children. A
grant hangs off the membership row, so leaving the organization ends it. Any party can be shared as
far as the table goes; `grantAccess` refuses companies until the personal area has something to
show for one.

The app has two frames. The office (`app-shell.tsx`, a sidebar) is for owners, admins and auditors.
The personal area (`personal-shell.tsx`, three tabs) is `/me/*` for everybody, and every page an
instructor or a member opens: they have no office, so an instructor's outing form sits in it too.
`hasOffice` in `lib/areas.ts` decides, and `/org/{slug}` sends each role to its own home. It is
navigation only: what a role may read or write is still the server's `rbac.ts`. `?person=` says
whose personal area is open.

The books (`createBooksService`) are reads for the owner and the auditor (`bk:books:read`), plus
reconciliation (`bk:reconcile`, owner only): ticking postings of a cash or bank account as matching
the statement, which the postings trigger allows and nothing else. Every view takes the same
filters (year or period, fiscal nature, boat, course, party), kept in the URL by the layout route.
The balance sheet is of the whole books on a day and refuses the dimension filters; earlier years'
result is shown as such, because closing a year locks it rather than moving its result to equity.
The trial balance and the account registers follow the same rule: income and expense accounts open
every fiscal year at zero, and the earlier years' result is one line of its own. A year is closed
only after it has ended.
Open items are as they stood at the end of a day, from the allocations dated by then.

Exports are files a procedure returns (`outputStructure: "detailed"`, `content-disposition:
attachment`), so a plain link to `/api/rest/...` downloads them with the session cookie. The
workbook (`bookkeeping.exports.xlsx`) has one sheet per report and a `SUM` total row; the Beancount
file (`bookkeeping.exports.beancount`) opens every account, carries the opening balances, and
asserts each closing balance the day after the period. Both are deterministic: the same books give
the same bytes. Their headers and narration are Italian whatever the user's language: like
receipts, they are documents for an Italian accountant. `@capp/core/testing` reads both back, for
the integration suite.

## Growing beyond the web app

- **API keys** — exist for the join form of a club's own website and for importing its lists
  (`directory/import.ts`, [docs/import.md](docs/import.md)): `orgOrApiKeyProcedure` in
  `packages/api/src/procedures.ts` accepts one in place of a session, with the scopes it was created
  with (`API_KEY_SCOPES`). To open another endpoint to them, add its scope there and build the
  procedure on `orgOrApiKeyProcedure`; `can()` checks the scope.
- **MCP server** — add `@better-auth/mcp` for OAuth and a `apps/mcp` (or a `/mcp` route) whose
  tools call the same router with `createRouterClient(appRouter, { context })`. Put its actor on the
  `mcp_agent` channel: whatever that records is a draft a person approves.
- **Mobile** — consume `/api/rest` with a client generated from `openapi.json`, or use
  `@orpc/client` with `import type { AppRouterClient } from "@capp/api"` for end-to-end types.
- **Self-hosting** — add `apps/node` with a Node HTTP server, implement the four ports (see the
  table above), pass `process.env` to `parseEnv`, and run the same SQL migrations. No package
  under `packages/` needs to change.

## Known shortcuts

Search for `shortcut:` in the code. Currently: operation lists are capped without pagination
(`packages/db/src/tenant/bookkeeping.ts`); a party's operations are found by its id inside the
stored input; reports, an account's register and the exports read a whole period into memory; the
directory filters every party in memory and its search is a capped substring scan
(`tenant/directory.ts`); two imports sent at the same moment can both add someone who has no tax
code (`directory/import.ts`); open items as of a past day ignore when a void happened; the public
join form is limited per address and per network, with no bot check (`routers/memberships.ts`); and
the books' export menu takes the calendar year of the period's end as the fiscal year.
