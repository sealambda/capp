# capp

A multi-tenant web app: sign up, create organizations, invite teammates, and keep each
organization's books — with every record isolated per organization.

It runs on Cloudflare Workers (D1, R2, Email Sending) and is built with TanStack Start, oRPC,
Better Auth and Drizzle. The business logic has no Cloudflare imports, so the same core can later
serve a public API, an MCP server, a mobile app or a self-hosted deployment.

- [ARCHITECTURE.md](./ARCHITECTURE.md) — how the packages fit together and how to extend them
- [CONTRIBUTING.md](./CONTRIBUTING.md) — conventions, database changes, tests

## Quick start

You need Node ≥ 22.18 and pnpm 12. No Cloudflare account and no secrets.

```sh
pnpm install
pnpm dev
```

Open <http://localhost:3000>. `pnpm dev` creates `apps/web/.dev.vars` from `.env.example`, applies
the migrations to a local D1 database, seeds it, and starts the app in the Workers runtime.

Demo accounts are seeded (password `password123` for all of them):

| Email               | Organization | Role                                    |
| ------------------- | ------------ | --------------------------------------- |
| `alice@example.com` | `acme`       | Owner (treasurer)                       |
| `sara@example.com`  | `acme`       | Admin (secretary)                       |
| `ivo@example.com`   | `acme`       | Member, linked to an instructor profile |
| `bob@example.com`   | `globex`     | Owner                                   |

The port is fixed at 3000 because `APP_URL` points at it. To start over with an empty database and
bucket, stop the server and delete `apps/web/.wrangler`.

## Using the app

1. **Sign up** at `/auth/sign-up`, or sign in with a demo account.
2. **Create an organization.** A new account has none, so you are asked for a name and a URL slug.
   Everything else lives under `/org/<slug>/`.
3. **Invite teammates** under Settings, and pick a role when inviting. Owners and admins invite
   members and rename the organization; what each role does in the books is in the table below.
4. **Switch or create organizations** from the menu at the top of the sidebar. The organization is
   part of the URL, so different tabs can show different organizations.
5. **Keep the books** under Bookkeeping. Pick what happened — a sailing outing, a membership card,
   a payment, an expense — fill in the short form, and the double-entry ledger, the members'
   statements, the receipts and the year-end reports follow from it. Nobody types an account code.
6. **Find anyone** under Directory: members, staff, customers and suppliers with what each owes and
   is owed, their cards and courses, and — for staff — who can sign in. Invite a person to the
   dashboard from their profile; accepting links their login to them. The list downloads as Excel.
   **Boats** and **Courses** are two short lists of their own: a boat is the school's or chartered,
   and carries whatever tags you give it.
7. **Open the books** (owner and auditor): income statement, balance sheet, trial balance, journal,
   account registers with bank reconciliation, open items and the fiscal reports. The accountant's
   Excel workbook and a Beancount ledger download from there.

   | Role                | In Bookkeeping and the Directory                                                                                                                      |
   | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Owner (treasurer)   | Records and cancels anything, pays instructors and suppliers, the books and exports, reconciles, sets prices, closes a year, deletes the organization |
   | Admin (secretary)   | Records member operations and outings, keeps the directory, boats and courses, invites members and auditors; treasury waits for the treasurer         |
   | Member (instructor) | Records their own outings and sees their own balance; anything about members waits for confirmation                                                   |
   | Auditor             | Reads everything, the books and exports included; changes nothing                                                                                     |

   What a role may only prepare is saved as a draft in "To confirm". Everything an AI assistant
   records through the agent endpoints (`/api/rest/orgs/<slug>/agent/tools`) is a draft too, for
   every role: a person confirms it before it touches the ledger.

Emails are not delivered in local development. When the app sends one (verification, password
reset, invitation), the dev server prints the sender, recipient and subject, plus the path of a
file holding the body. Open that file to get the link.

## Using the API

Every operation the web app performs is also available over REST, generated from the same
procedures and validation:

- `GET /api/rest/openapi.json` — the OpenAPI 3.1 specification
- `/api/rest/...` — the REST endpoints
- `/api/rpc/...` — the type-safe oRPC transport the web app uses
- `/api/auth/...` — Better Auth (sign-in, organizations, invitations)

Requests are authenticated with the session cookie:

```sh
curl -c cookies.txt -X POST http://localhost:3000/api/auth/sign-in/email \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"email":"alice@example.com","password":"password123"}'

curl -b cookies.txt http://localhost:3000/api/rest/me
curl -b cookies.txt http://localhost:3000/api/rest/orgs/acme/bookkeeping/operations
```

Asking for an organization you do not belong to returns `403`; a record that is not in the
organization you named returns `404`.

A club's own website can send join requests and read prices with an API key instead of a session: an
owner or admin creates one in Settings, and the site sends it as `Authorization: Bearer capp_live_…`
to `/api/rest/orgs/<slug>/intake/...`. Nothing else accepts API keys.

## Commands

| Command                                                 | What it does                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`                                              | Run the app locally on port 3000                                               |
| `pnpm check`                                            | Typecheck, unit and integration tests, lint, unused-code and dependency checks |
| `pnpm test` / `pnpm test:integration` / `pnpm test:e2e` | Unit / API against local D1 and R2 / browser tests                             |
| `pnpm build`                                            | Production build                                                               |
| `pnpm run deploy`                                       | Run the checks, build, apply migrations to the remote database, deploy         |

The first browser-test run on a machine needs
`pnpm --filter @capp/e2e exec playwright install chromium`. CONTRIBUTING.md lists the remaining
commands.

## Configuration

| Variable                          | Purpose                                                                   |
| --------------------------------- | ------------------------------------------------------------------------- |
| `APP_URL`                         | Public origin of the app. Used for auth redirects and links in emails     |
| `BETTER_AUTH_SECRET`              | Signs sessions. At least 32 characters; keep it secret                    |
| `EMAIL_FROM`                      | Default sender address                                                    |
| `NODE_ENV`                        | `development`, `test` or `production`. Production turns on secure cookies |
| `AUTH_REQUIRE_EMAIL_VERIFICATION` | `true` blocks sign-in until the email address is verified                 |

Locally these come from `apps/web/.dev.vars`. In production, `BETTER_AUTH_SECRET` is a Wrangler
secret and the rest are `vars` in `apps/web/wrangler.jsonc`.

## Deploying to Cloudflare

One-time setup, from `apps/web`:

```sh
pnpm exec wrangler login
pnpm exec wrangler d1 create capp-db                  # paste the database_id into wrangler.jsonc
pnpm exec wrangler r2 bucket create capp-assets
pnpm exec wrangler email sending enable example.com    # your sending domain, a zone on the account
pnpm exec wrangler email sending dns get example.com   # check the SPF and DKIM records
openssl rand -base64 32 | pnpm exec wrangler secret put BETTER_AUTH_SECRET
```

Then, in `apps/web/wrangler.jsonc`, replace the placeholder `database_id` and set `APP_URL` and
`EMAIL_FROM` under `vars`. Deploy from the repository root:

```sh
pnpm run deploy
```

Use `pnpm run deploy`, not `pnpm deploy`: the latter is a built-in pnpm command.

Two things to know before the first deploy:

- The production `vars` set `AUTH_REQUIRE_EMAIL_VERIFICATION` to `"true"`, so nobody can sign in
  until Email Sending works for your domain. Set it to `"false"` to launch without verification.
- On the Workers Free plan, Email Sending only delivers to verified destination addresses on the
  account. The Paid plan allows any recipient.

### A demo organization in production

`vela-demo` is a sailing school with three years of books and one member's whole story, Chiara
Conti's. After a deploy, seed it with a password of your own (12 characters or more) for its logins:

```sh
read -rs DEMO_PASSWORD && export DEMO_PASSWORD
pnpm i18n:compile && pnpm --filter @capp/web db:seed:demo --remote
```

Sign in as `alice@example.com`, its owner. Delete it under Settings, also when a seed stopped
halfway, and seed again to start over. Its people have `example.com` addresses, which the app never
writes to in production.

## Contributing

Contributions are welcome: start from [CONTRIBUTING.md](./CONTRIBUTING.md). You sign the
[Contributor License Agreement](./CLA.md) once, on your first pull request. Report a vulnerability
privately, as the [security policy](https://github.com/sealambda/.github/blob/main/SECURITY.md) says.

## Licence

Copyright © 2026 [Sealambda GmbH](https://www.sealambda.com) and the capp contributors.

capp is licensed under the [GNU Affero General Public License v3.0 only](./LICENSE). If you run a
modified version as a network service, you must offer its source code to its users: point
`SOURCE_URL` in `apps/web/src/components/source-link.tsx` at yours. Code copied from other projects
keeps its own licence, listed in [NOTICE.md](./NOTICE.md).
