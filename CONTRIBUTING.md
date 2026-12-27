# Contributing

Read [ARCHITECTURE.md](./ARCHITECTURE.md) first: it explains where code belongs. Everyone taking part
follows the [Code of Conduct](./CODE_OF_CONDUCT.md). Report a vulnerability privately, never in an
issue: see the [security policy](https://github.com/sealambda/.github/blob/main/SECURITY.md).

## Contributor License Agreement

Every contributor signs the [Individual Contributor License Agreement](./CLA.md) once. You keep full
ownership of your work and grant Sealambda GmbH the rights to distribute it under the AGPL-3.0-only
and under other terms, commercial ones included.

On your first pull request the CLA Assistant bot asks you to sign, by posting this exact sentence as
a comment:

> I have read the CLA Document and I hereby sign the CLA

Contributions made on behalf of a company need a Corporate CLA: email hello@sealambda.com before you
start.

Code copied from elsewhere keeps its licence, which must be compatible with the AGPL-3.0-only: add it
to [NOTICE.md](./NOTICE.md). Never commit real people's data; seeds and tests use invented people.

## Setup

You need Node ≥ 22.18 and pnpm 12. No Cloudflare account, no secrets.

```sh
pnpm install
pnpm dev          # migrates and seeds local D1, then serves http://localhost:3000
```

Sign in as `alice@example.com` (owner of `acme`) or `bob@example.com` (owner of `globex`) with
password `password123`. Emails are not delivered locally: the dev server prints each simulated
message's sender, recipient and subject, plus the path of a file holding its body — open that file
for the verification, reset or invitation link.

`pnpm dev` creates `apps/web/.dev.vars` from `.env.example` on first run. Local D1 and R2 data
live in `apps/web/.wrangler/`; delete that folder to start from scratch.

## Commands

| Command                                        | What it does                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`                                     | Local app on port 3000 (Vite + workerd, local D1/R2/email)                     |
| `pnpm check`                                   | Typecheck, unit + integration tests, Biome, knip, sherif — run before pushing  |
| `pnpm typecheck` / `pnpm lint` / `pnpm format` | TypeScript / Biome check / Biome fix                                           |
| `pnpm test`                                    | Unit tests (Vitest, Node)                                                      |
| `pnpm test:integration`                        | API tests inside workerd against local D1 + R2                                 |
| `pnpm test:e2e`                                | Builds, seeds, then runs Playwright against `vite preview`                     |
| `pnpm knip` / `pnpm sherif` / `pnpm jscpd`     | Unused code and deps / dependency alignment / duplication in `core` and `api`  |
| `pnpm i18n:compile` / `pnpm i18n:check`        | Compile the message catalogs / check every locale has the same keys and params |
| `pnpm db:generate`                             | Generate a SQL migration from schema changes                                   |
| `pnpm db:migrate:local` / `pnpm db:seed`       | Apply migrations to / seed local D1                                            |
| `pnpm cf-typegen`                              | Regenerate `apps/web/worker-configuration.d.ts` after editing `wrangler.jsonc` |
| `pnpm build` / `pnpm run deploy`               | Production build / run the checks, migrate remote D1 and deploy                |

`pnpm deploy` (without `run`) is a built-in pnpm command, so the script must be called with `run`.

First E2E run on a machine: `pnpm --filter @capp/e2e exec playwright install chromium`.

## Conventions

- **TypeScript** is strict, including `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `erasableSyntaxOnly` and `verbatimModuleSyntax`. No enums, no parameter properties, and
  `import type` for types.
- **Relative imports include the `.ts` / `.tsx` extension.** Node runs the sources directly (the
  seed script has no build step), and it requires them.
- **Biome** formats and lints everything. There is no ESLint or Prettier.
- **Dependencies** shared by several packages are declared once in the `catalog:` of
  `pnpm-workspace.yaml`. pnpm blocks very recent releases; do not add
  `minimumReleaseAgeExclude` entries to get around it — pick the previous version.
- **Generated files** are committed and never edited by hand:
  `apps/web/src/routeTree.gen.ts`, `apps/web/worker-configuration.d.ts`,
  `packages/db/migrations/`, `packages/db/src/auth-schema.ts`. The exception is
  `packages/i18n/src/generated/` (compiled messages): it is git-ignored and rebuilt by `pnpm dev`
  and before every typecheck, test and build.
- **Layout** uses Tailwind's logical utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`,
  `border-s`), not `ml-*`, `mr-*` or `text-left`, so it also works right-to-left.
- **UI is stock shadcn, for now.** Every screen is built from the components in `packages/ui`, at
  their own sizes and styles: no hand-written tables, tabs, selects, lists, empty states or
  alerts, and no classes that resize or restyle a component. Three kinds of class are fine on one:
  layout (width, alignment, spacing), what a shadcn block itself puts there, and what a state
  means (muted when archived, struck through when voided, destructive when overdue). Any other is
  an exception: a constant with a name (`figure`, `row` in `components/bookkeeping.tsx`) or a
  comment saying why. The app shell follows shadcn's `dashboard-01` and `sidebar-07` blocks, the
  auth pages `login-03`; charts are shadcn's, on Recharts. Something missing is added with the
  CLI (below) before anything is written by hand. Two departures are in, both in the components'
  own base styles in `packages/ui`, so no screen resizes anything: on a touch screen
  (`pointer: coarse`) controls grow to 44px targets and fields to 16px text, through
  `pointer-coarse:` classes; and a dialog taller than the screen scrolls inside itself. Any other
  design of our own comes later, once the flows have settled.
- **Forms** are TanStack Form, every one of them: `useAppForm`
  (`apps/web/src/components/form.tsx`) holds the values, validates them (a zod schema, or a
  function where the fields are only known at run time, as in a recipe's form) and submits, with
  `<form onSubmit={submit(form)}>` and `form.SubmitButton`. A text field is `field.TextField`;
  any other control is bound where the field renders (`value={field.state.value}`,
  `onChange={field.handleChange}`); a rule between fields is a listener. No `useState` per field
  and no `onSubmit` written by hand. A control outside a form (a filter kept in the URL) stays a
  plain controlled component.
- **Tables**: a list of records the reader may want in another order (people, open items) is a
  `DataTable` (`apps/web/src/components/data-table.tsx`, TanStack Table), whose headings sort. A
  report whose order carries meaning (a statement, a ledger, the journal) stays a `BooksTable`.
- **Comments** explain why, not what.

## Adding a UI component

```sh
pnpm --filter @capp/ui exec shadcn add <component>
```

`packages/ui` holds shadcn/ui components in the `base-nova` style: Base UI primitives. The CLI imports `cn` from the `cn` package; this repo keeps its own helper, so in the
generated file change `import { cn } from "cn"` to `"../lib/utils.ts"` and any
`@capp/ui/components/x` import to `./x.tsx`, and remove the `cn` dependency it adds to
`packages/ui/package.json`. Then run `pnpm format`.

Base UI differs from Radix where the components are used:

- Compose with `render`, not `asChild`: `<DropdownMenuItem render={<Link to="…" />}>`.
- A menu item reacts to `onClick`. `onSelect` type-checks (it is a DOM event) and never fires.
- A `DropdownMenuLabel` must sit inside a `DropdownMenuGroup`.
- `Button` renders `type="button"` unless told otherwise: a submit button says `type="submit"`.
- A link that looks like a button takes `buttonVariants({ variant: "outline" })` as its class.
  `button.tsx` merges those classes itself, our one change to that file: unmerged, the outline's
  border loses to the base's transparent one. Keep the change when the CLI rewrites the file.

`shadcn` is a devDependency of `packages/ui` for three reasons: `globals.css` imports
`shadcn/tailwind.css`, the command above, and the MCP server in `.mcp.json`, which starts inside
`packages/ui` because it reads `components.json` only from its working directory.

## Adding a UI string

1. Add the key to `packages/i18n/messages/en.json` and to every other locale's file. Placeholders
   are `{name}`; a plural is a message with variants (the `$schema` at the top of the file
   describes them).
2. Call it: `import { m } from "@capp/i18n/messages"`, then `m.my_key()` or `m.my_key({ name })`.
   `pnpm dev` recompiles on save. Call it while rendering or handling an event, never at module
   top level, where it would be evaluated once, in one language.
3. Run `pnpm i18n:check`.

Two rules:

- No translated strings in `packages/core`. Throw a `DomainError`; the UI translates its code with
  `translateDomainError` from `@capp/i18n/errors`.
- In emails and background tasks (`waitUntil`), pass `{ locale }` explicitly to every message:
  `m.email_invite_subject({ orgName }, { locale })`. The request's locale is not the recipient's.

To add a language, add it to `locales` in `packages/i18n/project.inlang/settings.json` and create
its `messages/<locale>.json`.

## Changing the database

1. Edit `packages/db/src/schema.ts`.
2. `pnpm db:generate` and review the SQL in `packages/db/migrations/`.
3. `pnpm db:migrate:local`.

Migrations are append-only once merged. D1 has no interactive transactions, so services avoid
`db.transaction`; what must be atomic (a ledger commit) is one `db.batch([...])`.

Drizzle does not model triggers. The ledger's invariants (balanced entries, immutable posted
entries, closed periods, no over-allocation) are triggers in hand-written migrations,
`0001_ledger_triggers.sql` and `0002_tenant_deletion.sql`: change them with a new `pnpm --filter @capp/db exec drizzle-kit
generate --custom` migration, and cover each with a test in `apps/web/test/bookkeeping-ledger.test.ts`.

To change Better Auth plugins: update `packages/auth/src/index.ts`, then regenerate
`packages/db/src/auth-schema.ts` with `pnpm dlx auth@latest generate` (pointing `--config` at a
small file that exports `auth` with the same plugins and `--output` at that path), and generate a
migration as above.

## Tests

- New rule in `packages/core` → a unit test next to it.
- New procedure → an integration test in `apps/web/test/`, including what another organization's
  member gets back (403 or 404).
- New user-facing flow → extend `tests/e2e/`. Specs create their own users with unique names, so
  they can run against a database that already has data. Sign-in is rate-limited (three attempts,
  counted until ten seconds pass without one): a spec that needs several seeded accounts signs
  each in once and swaps cookies, as `bookkeeping.spec.ts` does.
- New or changed bookkeeping recipe → a golden scenario in
  `apps/web/test/bookkeeping-golden.test.ts` asserting the exact postings, and a label for every
  new field and option in `packages/i18n/src/bookkeeping.ts` (its test fails until there is one).

## Git hooks and CI

`pnpm install` sets up lefthook: Biome fixes staged files on commit; typecheck, knip, sherif and
the message check run on push. CI (`.github/workflows/ci.yml`) runs `pnpm check`,
`pnpm i18n:check`, `pnpm jscpd`, `pnpm build`, `pnpm test:e2e` and a gitleaks scan of the history.

Keep pull requests small and stacked rather than large; rebase instead of merging.

## Deploying

See [Deploying to Cloudflare](./README.md#deploying-to-cloudflare) in the README.
