## 1. Key Architectural Decisions

### 1.1 No fiscal columns on `organization` — use defaults + tags

We do **not** add `rasd_number`, `bollo_exempt`, `regime_398`, or `cash_limit_cents` columns to Better Auth's `organization` table.

* **Default behavior:** For v1, every organization assumes the standard Italian ASD profile in code (`currency: "EUR"`, `fiscalYearStartMonth: 1`, `cashLimitCents: 99_999`, `tags: ["it-asd", "regime-398", "bollo-exempt"]`).
* **Per-org overrides without schema bloat:** Read an optional JSON `metadata` payload on Better Auth's existing `organization` table (accessed via `OrgProfilePort`) holding only:
```ts
export type OrgBookkeepingProfile = {
  tags: string[]; // defaults to ["it-asd", "regime-398", "bollo-exempt"]
  legalName: string; // fallback: organization.name
  legalAddress?: string;
  taxCode?: string; // Codice Fiscale (for receipt header)
  vatNumber?: string; // Partita IVA (optional)
  fiscalYearStartMonth: number; // default: 1
};

```


* Behavior checks tags (`hasTag(profile, "regime-398")`, `hasTag(profile, "bollo-exempt")`) rather than rigid boolean columns. When a second school needs ordinary VAT or a non-Italian regime, only its `tags` change.

### 1.2 Minimal `Party` decoupled from Better Auth `user` and future *Libro Soci*

Better Auth owns authentication (`user`, `session`) and workspace access (`organization`, `member`). A `user` is a login; a `party` is an accounting counterparty (a member, a 10-year-old student with no login, a parent payer, a supplier, or UISP/FIV).

* **Separate module boundary:** Bookkeeping **never** owns people, boats, or courses, and **never** imports their tables. Instead, `packages/core/src/bookkeeping/ports.ts` defines small read-only ports (`PartyDirectoryPort`, `FleetPort`, `CoursesPort`) plus a `DomainEffect` union emitted on commit/void.
* **Three thin slices beside the ledger, one per port:** `directory` (`dir_parties`, `dir_memberships`), `fleet` (`flt_boats`, `flt_boat_logs`) and `courses` (`crs_courses`, `crs_enrollments`), each with the bare minimum columns required by bookkeeping. People are not mixed with the things they sail on or sign up for.
* **Explicit, nullable link to Better Auth `user`:** `dir_parties.userId` is a nullable FK referencing Better Auth's `user.id` with a unique index on `(organizationId, userId)`.
* Lets the app resolve "the currently logged-in instructor" or "my personal statement" without forcing minors, suppliers, or federations to have user accounts.
* When the dedicated *Libro Soci* module is built later, it enriches `dir_parties` / `dir_memberships` (or swaps the `PartyDirectoryPort` implementation) with zero changes to the ledger core.



### 1.3 Multi-tenancy delegated to Better Auth & `capp`

Tenancy is already solved by `capp`:

* Better Auth `organization` + `member` tables own tenant membership.


* Routes live under `/org/$orgSlug/...` and procedures build on `orgProcedure`, which injects `Actor` and `createTenantDb(db, organizationId)`.


* Every new table in `packages/db` simply follows `capp`'s standard rule: `organizationId` FK (`onDelete: "cascade"`) + composite index `(organizationId, id)`, all queries exposed only through `createTenantDb`, and cross-tenant isolation verified in integration tests.



### 1.4 Atomic double-entry on Cloudflare D1 without `db.transaction`

D1 does not support interactive transactions (`db.transaction`). We guarantee strict ACID double-entry atomicity using **D1 `db.batch([...])` + SQLite triggers**:

1. Drafts live **only** in `bk_operations` (`status = 'draft'`, `journal_entry_id = null`). Previewing a draft runs the pure recipe compiler in memory; discarding a draft never touches ledger tables.
2. Posting an operation computes a deterministic `CommitPlan` (with pre-generated UUIDv7 IDs) in `packages/core`, then passes it to `BookkeepingRepo.commitPlan(...)`, which executes all writes in **one `db.batch([...])`** (atomic transaction in SQLite/D1).
3. Inside that batch, `bk_journal_entries` is inserted as `status = 'staging'`, all `bk_postings` are inserted, and the final statement updates `bk_journal_entries.status = 'posted'`. A SQLite `BEFORE UPDATE` trigger aborts the entire batch if `SUM(amount_cents) != 0`, posting count `< 2`, or `entry_date` falls in a closed period.

## 2. Package Boundaries & File Layout

Follow `capp`'s strict dependency graph (`apps/web -> api -> core -> db`; `core` never imports Drizzle or oRPC; `apps/web` never imports `@capp/db`):

```text
packages/db/src/
  schema/
    auth.ts                  # existing Better Auth tables (untouched)
    directory.ts             # NEW: minimal dir_parties, dir_memberships
    fleet.ts                 # NEW: flt_boats, flt_boat_logs
    courses.ts               # NEW: crs_courses, crs_enrollments
    bookkeeping.ts           # NEW: bk_accounts, bk_prices, bk_periods, bk_operations,
                             #      bk_journal_entries, bk_postings, bk_open_items, bk_allocations, bk_receipts
  migrations/
    0000_init.sql            # drizzle-kit generated
    0001_ledger_triggers.sql # hand-written SQLite triggers
    0002_tenant_deletion.sql # lets the ledger go when its organization is deleted
  tenant/
    directory.ts             # NEW: tenant-scoped DirectoryRepo implementing PartyDirectoryPort
    fleet.ts, courses.ts     # NEW: tenant-scoped repos implementing FleetPort, CoursesPort
    effects.ts               # NEW: the rows a commit writes outside the ledger (cards, enrolments, boat log)
    bookkeeping.ts           # NEW: tenant-scoped BookkeepingRepo (uses db.batch)
  seed/
    sailing-club.ts          # NEW: 22-account CoA + 2026 prices + sample boats/federations

packages/core/src/
  rbac.ts                    # EXTEND: add bookkeeping roles/actions
  bookkeeping/
    types.ts                 # MoneyCents, FiscalNature, Primitive, CommitPlan, VoidPlan, DomainEffect
    ports.ts                 # BookkeepingRepo, PartyDirectoryPort, FleetPort, CoursesPort, OrgProfilePort
    errors.ts                # Typed domain errors (UnbalancedEntryError, CashLimitExceededError, ...)
    primitives.ts            # Pure compilers for the 5 primitives (charge, payment_received, accrual, payment_made, transfer)
    recipes/
      schema.ts              # Declarative recipe types + Zod input schema builder
      registry.ts            # Every recipe, in its current form
      compiler.ts            # Pure function: (recipe, input, context) -> CompiledOperation
    statements.ts            # Pure derivations: memberStatement, instructorStatement, cashBasisRendiconto, registroIvaMinori
    receipts.ts              # Pure receipt document builder (DM 28/03/2007 + Art. 27-bis)
    service.ts               # BookkeepingService: submit, approveDraft, discardDraft, voidOperation, queries

packages/api/src/
  routers/
    directory.ts             # NEW: minimal party/boat/course pickers + resolve_party
    bookkeeping.ts           # NEW: recipe submission, draft inbox, void, statements, receipts, reports
  router.ts                  # MOUNT directory & bookkeeping routers under orgProcedure

apps/web/src/routes/org/$orgSlug/
  bookkeeping/
    index.tsx                # Dashboard + quick-action dock + draft inbox badge
    new.$recipeId.tsx        # Dynamic minimal-tap recipe form renderer
    inbox.tsx                # Draft approval inbox (AI & staff drafts)
    operations.$opId.tsx     # Plain-Italian operation detail + receipt + void button
    members.$partyId.tsx     # Member statement (Estratto conto socio)
    instructors.$partyId.tsx # Instructor statement + €400/mo cap meter
    reports.tsx              # Rendiconto (cassa/competenza), Registro IVA minori, per-boat P&L

```

## 3. Port Interfaces (`packages/core/src/bookkeeping/ports.ts`)

```ts
export interface PartyRef {
  id: string;
  userId: string | null;
  kind: "person" | "organization";
  displayName: string;
  taxCode: string | null;
  birthYear: number | null;
  tags: string[]; // e.g. ["member", "instructor", "supplier", "federation"]
}

export interface PartyFiscalContext {
  party: PartyRef;
  isActiveMember: boolean; // derived from active membership at `onDate`
  isInstructor: boolean;   // derived from tags.includes("instructor")
  pricingRole: "instructor" | "member" | "non_member";
}

export interface PartyDirectoryPort {
  getPartyById(partyId: string): Promise<PartyRef | null>;
  getPartyByUserId(userId: string): Promise<PartyRef | null>;
  getPartyByCode(code: string): Promise<PartyRef | null>; // e.g. "UISP", "FIV"
  getPartyFiscalContext(partyId: string, onDate: string): Promise<PartyFiscalContext | null>;
  searchParties(params: {
    query: string;
    filterTag?: string;
    activeMemberOn?: string;
    limit?: number;
  }): Promise<Array<PartyRef & { isActiveMember: boolean; lastActivityDate: string | null }>>;
  hasMembership(partyId: string, seasonYear: number): Promise<boolean>;
}

// What the ledger knows of a boat or a course: enough to name it. How a boat is used is said on
// the operation, never on the boat.
export interface ActivityRef { id: string; code: string; name: string }

export interface FleetPort {
  getBoat(boatId: string): Promise<ActivityRef | null>;
  listBoats(): Promise<Array<ActivityRef & { active: boolean }>>;
}

export interface CoursesPort {
  getCourse(courseId: string): Promise<ActivityRef | null>;
  listCourses(): Promise<Array<ActivityRef & { active: boolean }>>;
}

export interface OrgProfilePort {
  getProfile(): Promise<OrgBookkeepingProfile>;
}

```
