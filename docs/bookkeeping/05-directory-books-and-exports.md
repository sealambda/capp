### Document 5: `docs/bookkeeping/05-directory-books-and-exports.md`

This specification extends Documents 1–4 (`01-architecture-and-boundaries.md` through `04-api-ui-and-delivery-plan.md`) without altering the ledger kernel's ACID batch invariants or Better Auth tenancy boundaries.

---

#### 1. Scope & Deltas from Documents 1–4

| Area | What Changes |
| --- | --- |
| **Directory Module** | Promotes `dir_*` from an internal picker stub to a first-class top-level module (`/org/$orgSlug/directory`) covering Members (*Soci*), Staff & Instructors, Corporate/School Customers, Suppliers & Federations. Boats and courses are not people: they are two modules of their own (`/org/$orgSlug/fleet`, `/org/$orgSlug/courses`).

 |
| **Staff Dashboard Access** | Adds Better Auth invite, link, role-change, and revoke flows directly from Directory while keeping `dir_parties` decoupled from Better Auth `user`.

 |
| **Unified Party Balances** | Replaces the split `/bookkeeping/members.$partyId` and `/bookkeeping/instructors.$partyId` views with a single ledger-backed **Party Financial Position** (`PartyStatement`) embedded in `/directory/$partyId` and summarized on every Directory row—showing AR (*Ci deve*), AP (*Dobbiamo*), Deposits (*Cauzioni*), and Net Position simultaneously for every person or company.

 |
| **Commercial & Multi-Role Flows** | Adds recipe #14 (`vendita_commerciale`) for B2B team-building/school/sponsorship invoicing, generalizes course enrollment and AR collection across `1200` and `1210`, and enables zero-cash pure netting in `pagamento_istruttore`.

 |
| **Simplified Dashboard** | Strips `/org/$orgSlug/bookkeeping` down to a role-adaptive daily capture hub (KPI health strip, 4–5 primary dock actions + drawer for month-end recipes, recent activity feed).

 |
| **Fava-Baseline Books** | Replaces `/bookkeeping/reports` with a dedicated `/bookkeeping/books/*` accounting workbench (`Conto Economico`, `Stato Patrimoniale`, `Bilancio di Verifica`, `Libro Giornale`, `Scheda Conto` with reconciliation, `Partite Aperte`, and `Report Fiscali`).

 |
| **Excel & Beancount Exports** | Adds pure-TypeScript `.xlsx` export (full accountant multi-sheet workbook + scoped view/directory exports) and an optional deterministic `.beancount` export safe for Cloudflare Workers.

 |

##### Updated Route Map (`apps/web/src/routes/org/$orgSlug/`)

```text
/org/$orgSlug/
  bookkeeping/
    index.tsx                  # Simplified daily hub (dock actions, health strip, recent ops)
    new.$recipeId.tsx          # Dynamic minimal-tap recipe form renderer (accepts ?partyId=...)
    inbox.tsx                  # Draft approval inbox (AI & staff drafts)
    operations.$opId.tsx       # Plain-Italian operation detail + receipt + void
    books/                     # Fava-baseline workbench (owner & auditor only)
      route.tsx                # Shared layout + URL-synced global filter bar + Export menu
      index.tsx                # Income Statement (Conto Economico)
      balance-sheet.tsx        # Balance Sheet (Stato Patrimoniale)
      trial-balance.tsx        # Trial Balance (Bilancio di Verifica)
      journal.tsx              # General Journal (Libro Giornale)
      accounts.$code.tsx       # Account Register + sparkline + inline reconciliation
      open-items.tsx           # Open AR / AP / Deposits (Partite Aperte)
      fiscal.tsx               # Cash/Accrual Rendiconto + Registro IVA minori (L. 398/1991)
  directory/
    index.tsx                  # Tabs: Soci | Staff | Clienti | Fornitori & Enti | Barche & Corsi
    $partyId.tsx               # Unified profile: Anagrafica, Tessere & Corsi, Situazione Contabile, Accesso Dashboard
  settings/                    # Org fiscal profile/tags, fiscal period close (prices have their own tab: `/org/$orgSlug/prices`)

```

---

#### 2. Database Schema & Query Deltas (`packages/db`)

Follow all existing `capp` conventions: 3-letter ID prefixes + UUIDv7, `organizationId` FK (`onDelete: "cascade"`), composite index `(organizationId, id)`, Unix ms UTC timestamps, `YYYY-MM-DD` business dates, integer cents.

##### 2.1 Schema Additions (`0004_directory_and_books.sql`)

* **`packages/db/src/schema/directory.ts`**
* **`dir_parties` (add columns):**
* `email`: `text("email")` (nullable)
* `phone`: `text("phone")` (nullable)
* `vatNumber`: `text("vat_number")` (nullable — Partita IVA for corporate customers, suppliers, federations)
* `notes`: `text("notes")` (nullable)
* Add partial index `idx_dir_parties_org_email` on `(organizationId, email) WHERE email IS NOT NULL`.
* Standardized `tagsJson` values: `"member"`, `"instructor"`, `"staff"`, `"customer"`, `"supplier"`, `"federation"`. A single party may hold multiple tags simultaneously (e.g., `["member", "instructor"]` or `["supplier", "customer"]`).


* **New table `dir_party_invitations` (prefix `piv_`):**
* `id`: text PK (`piv_...`)
* `organizationId`: text NOT NULL FK $\to$ `organization.id` (`onDelete: "cascade"`)
* `partyId`: text NOT NULL FK $\to$ `dir_parties.id` (`onDelete: "cascade"`)
* `invitationId`: text NOT NULL FK $\to$ Better Auth `invitation.id` (`onDelete: "cascade"`)
* `createdAt`: integer NOT NULL
* Constraints: `UNIQUE(organizationId, invitationId)`, `INDEX(organizationId, partyId)`.
* Keeps Better Auth's `user`, `member`, and `invitation` tables untouched.






* **`packages/db/src/schema/bookkeeping.ts`**
* **`bk_accounts` (add columns):**
* `parentCode`: `text("parent_code")` (nullable — e.g. `"4000"` group or tree parent; nothing sets or reads it yet)
* `beancountName`: `text("beancount_name")` (nullable — e.g. `"Assets:Liquid:Bank"`, `"Income:Institutional:Courses"`, `"Liabilities:Payables:Instructors"` for deterministic `.beancount` export)


* **`bk_open_items` (add column):**
* `dueDate`: `text("due_date")` (nullable `YYYY-MM-DD` — used for commercial invoices, supplier bills, and aging buckets in `/books/open-items`)





##### 2.2 New Tenant Repository Queries

Add strictly inside `createTenantDb` (`packages/db/src/tenant/`):

* **`tenant/directory.ts`:**
* `listPartiesWithBalances(filter)` — Single aggregated query joining `dir_parties`, active `dir_memberships` for current season, Better Auth `member` (via `userId`), pending `dir_party_invitations`, and aggregated balances from `bk_postings` (`1200`, `1210`, `2010`, `2020`, `2040`, `2050`) plus open-item counts. Never N+1 query per party row.
* `createParty`, `updateParty`, `archiveParty`, `linkUserToParty`, `unlinkUserFromParty`.
* `createPartyInvitationLink`, `findPartyInvitationByInvitationId`, `deletePartyInvitationLink`.
* `createBoat`, `updateBoat`, `createCourse`, `updateCourse`.


* **`tenant/bookkeeping.ts`:**
* `getPartyFinancialData(partyId)` — Fetches all `bk_open_items`, active `bk_allocations`, and posted `bk_postings` referencing `partyId` (plus linked `bk_operations` summaries) in 3 indexed queries.
* `getTrialBalanceRows(filter)` — SQL `GROUP BY accountId` returning `openingCents` (`entryDate < from`), `debitCents` (`amountCents > 0` in `[from, to]`), `creditCents` (`ABS(amountCents < 0)` in `[from, to]`), and `closingCents`, supporting dimension filters (`fiscalNature`, `boatId`, `courseId`, `partyId`).
* `getMonthlyAccountMovements(filter)` — SQL `GROUP BY accountId, substr(entryDate, 1, 7)` for monthly Income Statement columns.
* `listJournalEntries(filter, cursor)` — Paginated reverse-chronological entries with nested postings and joined account/party/boat/course labels.
* `getAccountRegister(accountCode, filter)` — Opening balance before `from` + chronological postings in `[from, to]` for running balance and reconciliation.
* `setPostingsReconciled(postingIds, reconciledAt)` — Updates ONLY `reconciledAt` on liquid accounts (`isLiquid = true`); never touches `amountCents`, `accountId`, or `entryDate` (enforced in SQLite trigger update allowlist).



*(Trigger note: ensure the `bk_postings` immutability trigger in `0003_bookkeeping.sql` permits updating only `reconciled_at` and `bank_reconciliation_id` while continuing to `ABORT` any modification to `amount_cents`, `account_id`, `party_id`, `fiscal_nature`, `boat_id`, `course_id`, or `journal_entry_id`.)*

---

#### 3. Unified Party Debits & Credits Model (`packages/core`)

A `Party` is one counterparty regardless of how many roles they play at the school. A single person or organization can simultaneously owe the ASD money, be owed money by the ASD, and hold a security deposit.

##### 3.1 Pure Computation Contract (`computePartyStatement` in `packages/core/src/bookkeeping/statements.ts`)

```ts
export interface PartyBalanceSummary {
  partyId: string;
  receivableDueCents: number;     // Net AR owed TO the ASD (1200 + 1210; can be < 0 if party has net credit)
  receivableInstitutionalCents: number; // 1200 balance
  receivableCommercialCents: number;    // 1210 balance
  payableDueCents: number;        // Net AP owed BY the ASD (2010 + 2020 + 2040; >= 0)
  payableByAccount: {
    "2010": number; // Instructor reimbursements
    "2020": number; // Supplier invoices
    "2040": number; // Federation pass-throughs (UISP/FIV)
  };
  depositsHeldCents: number;      // 2050 held security deposits (>= 0; NEVER netted)
  netPositionCents: number;       // receivableDueCents - payableDueCents (>0: owes us; <0: we owe them)
  nettableInstructorCents: number;// min(max(0, openArInstitutionalCents), payableByAccount["2010"])
}

export interface PartyStatement {
  party: PartyRef;
  summary: PartyBalanceSummary;
  receivables: {
    openItems: OpenItemDetail[];  // Open/partial 1200 & 1210 items (course, outing, rental, commercial invoice)
    unallocatedCreditCents: number;
  };
  payables: {
    openItems: OpenItemDetail[];  // Open/partial 2010, 2020, 2040 items (lessons, supplier bills, card fees)
  };
  deposits: {
    heldCents: number;
    byBoat: Array<{ boatId: string | null; boatName: string | null; heldCents: number }>;
  };
  instructorCap: {                // Present when party has "instructor" tag or any 2010 activity
    monthKey: string;             // e.g. "2026-06"
    monthSettledGrossCents: number;
    monthlyCapCents: 40_000;
    ytdSettledGrossCents: number;
  } | null;
  history: PartyLedgerLine[];     // Reverse-chronological operations/postings touching this party
}

```

##### 3.2 Hard Subledger-to-Ledger Invariants (Asserted in Tests)

For every `partyId`:

1. `summary.receivableInstitutionalCents === sum(bk_postings where account = 1200 and partyId)`
2. `summary.receivableCommercialCents === sum(bk_postings where account = 1210 and partyId)`
3. `summary.receivableDueCents === sum(receivables.openItems.openCents) - receivables.unallocatedCreditCents`
4. `summary.payableByAccount[code] === -sum(bk_postings where account = code and partyId)` for `code ∈ {2010, 2020, 2040}`
5. `summary.depositsHeldCents === -sum(bk_postings where account = 2050 and partyId)`
6. `summary.netPositionCents === summary.receivableDueCents - summary.payableDueCents`

##### 3.3 How Multi-Role & Commercial Counterparty Scenarios Work

| Real-World Scenario | Party Setup | Ledger & Open Items | What Directory Shows & Available 1-Click Actions |
| --- | --- | --- | --- |
| **1. Instructor owes for boat rental AND is owed for a lesson** | `kind: "person"`, `tags: ["member", "instructor"]` | `noleggio_barca` $\to$ AR OpenItem `1200` (€75). `uscita_vela` $\to$ AP OpenItem `2010` (€60 × 2 = €120). | **Ci deve:** €75 · **Dobbiamo:** €120 · **Saldo netto:** Dobbiamo €45 · **Compensabile:** €75. Button **Compensa e paga** opens `pagamento_istruttore` pre-selecting the €120 AP + €75 AR netting $\to$ pays €45 by bank transfer; counts €120 gross toward €400/mo RASD cap.

 |
| **2. Instructor enrolls in a course as a student** | Same `Party` (`tags: ["member", "instructor"]`, active membership) | `iscrizione_corso` $\to$ AR OpenItem `1200` (€700) + `crs_enrollments` row. Existing `2010` lesson AP (€120). | **Ci deve:** €700 · **Dobbiamo:** €120 · **Saldo netto:** Ci deve €580. Can either **Registra incasso** (€700) OR **Compensa** (€120 pure zero-cash netting via `pagamento_istruttore`, leaving €580 open on the course). |
| **3. Company is a team-building customer paying later by bank transfer** | `kind: "organization"`, `tags: ["customer"]`, `vatNumber` | `vendita_commerciale` (`paidNow: false`, `account: 4110`, `gross: €1,220`, `dueDate`) $\to$ DR `1210` €1,220, CR `4110` €1,000, CR `2030` €220 + AR OpenItem `1210`. | Appears in `Clienti & Aziende` with **Ci deve:** €1,220 (Commerciale) + due date badge. When transfer arrives, **Registra incasso** settles `1210` (`DR 1010 / CR 1210`), marks open item `settled`, and skips institutional ASD receipt generation. |
| **4. Student owes money for a course** | `kind: "person"`, `tags: ["member"]` | `iscrizione_corso` $\to$ AR OpenItem `1200` (€700). | Appears in `Soci` with **Ci deve:** €700. Clicking **Registra incasso** opens `incasso_socio` with `partyId` and the €700 course item pre-selected; bank transfer settles `1200` and issues the DM 28/03/2007 institutional receipt.

 |
| **5. Supplier bill awaiting payment** | `kind: "organization"`, `tags: ["supplier"]`, `vatNumber` | `spesa_generica` (`paidNow: false`, `supplier`) $\to$ AP OpenItem `2020`. | Appears in `Fornitori & Enti` with **Dobbiamo:** €X. Button **Paga fornitore** opens `pagamento_fornitore` pre-filled with open `2020` items. |

##### 3.4 Recipe Registry Deltas (`packages/core/src/bookkeeping/recipes/registry.ts`)

1. **New Recipe #14 — `vendita_commerciale` (v1):**
* **Fields:** `customer` (`partyId`), `date`, `dueDate?`, `incomeAccountCode` (`"4110"` | `"4120"`), `description`, `grossAmountCents` (`> 0`), `vatRateBps` (default `2200`, supports `0` for VAT-exempt cases), `boat?`, `invoiceRef?`, `paidNow` (boolean, default `false`), `paymentMethod?`.
* **Primitives:** `charge` targeting `1210` (`fiscalNature: "commercial"`, splitting net to `incomeAccountCode` and VAT to `2030`) + conditional `payment_received` (`counterAccount: "1210"`, `generateReceipt: false`).
* **RBAC:** `bk:treasury_ops:post` (`owner` posts; `admin` creates draft; `member` no access).




2. **Generalize `incasso_socio` (UI label: "Registra incasso"):**
* Accepts `allocations[]` referencing open AR items on **either** `1200` (institutional) or `1210` (commercial).
* If a single payment covers items from only one control account (`1200` or `1210`), sets `counterAccount` accordingly. Rejects a single `incasso_socio` mixing `1200` and `1210` in the same operation with a clear validation message (split into two collections so receipt and VAT tracking remain unambiguous).
* Triggers DM 28/03/2007 institutional receipt **only** when `counterAccount === "1200"`.




3. **Generalize `iscrizione_corso_patente` $\to$ support all course types:**
* Keep `recipeId: "iscrizione_corso_patente"` working for backwards compatibility (or alias `iscrizione_corso`), and charge the course price picked in the form (tag `corso`): licence sessions and types, sailing courses, a day of a course, a price for instructors. Courses have no type of their own.


* Allows any `Party` with an active membership on `date`—including instructors—to enroll as a student.


4. **Refine `pagamento_istruttore` for full & partial netting:**
* Permit `netPayoutCents = apTotal - nettingTotal === 0` (pure zero-cash compensation). When `netPayoutCents === 0`, `method` is optional and only the `transfer(from: "1200", to: "2010", kind: "netting")` primitive is emitted—no `payment_made` leg.
* Explicitly allow an `arNettingAllocations` item whose `amountCents < openItem.openCents` (e.g., offsetting €120 of lesson pay against a €700 course charge, leaving €580 open on `1200`).



---

#### 4. Directory Module & Staff Dashboard Access (`packages/core/src/directory/service.ts`)

##### 4.1 Directory UI (`/org/$orgSlug/directory`)

* **Top tabs:** `Soci` (`tags` includes `member`) | `Staff & Istruttori` (`instructor` or `staff` or linked `userId`) | `Clienti & Aziende` (`customer`) | `Fornitori & Enti` (`supplier` or `federation`) | `Tutti` | `Barche & Corsi`.
* **Inline balance columns on every party tab:** `Nome / Ragione Sociale` · `Ruoli / Tessera` · `Ci deve (AR)` · `Dobbiamo (AP)` · `Saldo netto` · `Accesso` (on Staff tab).
* **Quick filter chips:** `Tutti` | `Ci devono (> 0)` | `Dobbiamo (> 0)` | `Compensabili (AR & AP)` | `Con cauzione` | `Tessera attiva / scaduta`.
* **Export button:** **Esporta Rubrica Excel** exports the currently filtered list including all balance columns.
* **Single Party Profile (`/org/$orgSlug/directory/$partyId`):**
* **Header:** Display name, kind (`Persona` / `Azienda`), tags, quick-action bar (pre-filled with `?partyId=...`: **Registra incasso**, **Compensa / Paga**, **Nuova uscita**, **Rinnova tessera**, **Nuova vendita**).
* **Tab 1 — Situazione Contabile (default when arriving from balance badges):**
* Summary strip: `Ci deve` (`1200` + `1210`) · `Dobbiamo` (`2010` + `2020` + `2040`) · `Saldo netto` · `Cauzioni` (`2050`, shown if > 0).
* **Crediti aperti (Ci deve):** List of open AR items with inline settle / apply-credit buttons.
* **Debiti aperti (Dobbiamo):** List of open AP items with inline pay / net buttons (plus the €400/month RASD cap progress bar if instructor).


* **Storico movimenti:** Chronological plain-Italian ledger activity linking to `/bookkeeping/operations/$opId`.


* **Tab 2 — Anagrafica:** Editable name, kind, Codice Fiscale, Partita IVA (`vatNumber`), birth year, email, phone, tags, notes, archive toggle.
* **Tab 3 — Tessere & Corsi:** Season membership cards (`dir_memberships`) and course enrollments (`crs_enrollments`).


* **Tab 4 — Accesso Dashboard:** Shown for `kind === "person"` to `owner` and `admin`.



##### 4.2 Staff Access Control State Machine

Built on top of Better Auth's `organization` plugin (`member` + `invitation`) without duplicating auth tables:

| Party Auth State | UI Badge | Actions | Service Method |
| --- | --- | --- | --- |
| `userId == null`, no pending `dir_party_invitations` | `Nessun accesso` | **Invita alla dashboard** (email + role) or **Collega utente esistente** | `inviteStaff` / `linkExistingUser` |
| `userId == null`, pending `dir_party_invitations` | `Invito in attesa` | **Reinvia invito**, **Copia link**, **Annulla invito** | `resendStaffInvite` / `cancelStaffInvite` |
| `userId != null`, active Better Auth `member` | `Attivo · <Role>` | **Cambia ruolo**, **Revoca accesso**, **Scollega questo accesso** | `updateStaffRole` / `revokeStaffAccess` / `unlinkUser` |

**Hard invariants:**

* **Auto-link on invite acceptance:** Better Auth's `afterAcceptInvitation` hook looks up `dir_party_invitations` by `invitationId`. If found, sets `dir_parties.userId = acceptedUser.id` and deletes the `dir_party_invitations` row. Immediately enables `uscita_vela` instructor auto-selection and personal statement visibility.


* **Role ceiling:** `admin` can invite/modify/revoke `member` and `auditor` roles only; only `owner` can assign, modify, or revoke `owner` and `admin` roles.
* **Last-owner guard:** `updateStaffRole` and `revokeStaffAccess` reject demoting or removing the organization's last remaining `owner` (`LastOwnerError`, HTTP 409).
* **History preservation:** `revokeStaffAccess` removes the Better Auth `member` row and sets `dir_parties.userId = null` without deleting or modifying `dir_parties`, `bk_postings`, `bk_open_items`, or `flt_boat_logs`.

---

#### 5. Simplified Bookkeeping Dashboard (`/org/$orgSlug/bookkeeping`)

Moving party statements to **Directory** and accounting reports to **Books** simplifies the daily hub to two role-specific layouts:

* **Instructor (`member`):**
* 2 dock buttons: **Registra uscita** (`uscita_vela`), **Noleggio barca** (`noleggio_barca`).
* Compact self-card: current month €400 RASD cap progress + own open reimbursements (`2010`) + own open charges (`1200`), clicking through to their own `/directory/$myPartyId` statement.
* Last 10 operations they created.


* **Secretary (`admin`) & Treasurer (`owner`):**
1. **Header bar:** Title + (for `owner`/`auditor`) **Contabilità (Books)** button and **Esporta Excel** quick-download button.
2. **Health Strip (4 KPI cards, the section cards of shadcn's `dashboard-01`):**
* `Cassa (1000)` $\to$ opens `/books/accounts/1000` (or shows balance for `admin`)
* `Banca (1010)` $\to$ opens `/books/accounts/1010`
* `Crediti aperti` (`1200 + 1210`) $\to$ opens `/directory?balance=receivable`
* `Bozze in attesa` $\to$ opens `/bookkeeping/inbox` (badge highlights count > 0)


3. **Primary Action Dock (5 buttons):** `Uscita vela` · `Incasso` · `Tesseramento` · `Nuova spesa` · `Iscrizione corso`, plus a compact **`+ Altre operazioni`** dialog containing the remaining 9 infrequent/month-end recipes (`noleggio_barca`, `vendita_commerciale`, `pagamento_istruttore`, `pagamento_fornitore`, `versamento_cassa_banca`, `rimborso_socio`, `regolamento_pos`, `gestione_cauzione`, `riversamento_tessere`, `stralcio_credito`).


4. **Recent Activity Feed:** Last 20 operations rendered in plain Italian (`summaryIt`), filterable by search/status (`Registrata`, `Bozza`, `Annullata`), opening `/bookkeeping/operations/$opId`.





**Jargon boundary:** Account codes (`1010`, `2010`) and double-entry terms (`Dare/Avere`) never appear in `/bookkeeping` or `/directory`; they live strictly inside `/bookkeeping/books/*`.

---

#### 6. Fava-Baseline Accounting Workbench (`/org/$orgSlug/bookkeeping/books`)

Accessible to `owner` and `auditor` roles only (`bk:books:read`).

##### 6.1 Shared URL-Synced Filter Bar (`books/route.tsx`)

Validated via TanStack Router `validateSearch` and persisted across all Books sub-routes:

```ts
const booksSearchSchema = z.object({
  year: z.coerce.number().int().optional(),       // defaults to current fiscal year
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fiscalNature: z.enum(["all", "institutional", "commercial"]).default("all"),
  boatId: z.string().optional(),
  courseId: z.string().optional(),
  partyId: z.string().optional(),
  basis: z.enum(["accrual", "cash"]).default("accrual"),
  q: z.string().optional(),                       // narration / receipt / ref search
});

```

Switching between Income Statement, Balance Sheet, Trial Balance, and Journal preserves the active filter slice and makes every report URL bookmarkable.

##### 6.2 Pure Accounting Derivations (`packages/core/src/bookkeeping/books.ts`)

| View & Route | Pure Function | Layout & Key Behavior |
| --- | --- | --- |
| **Conto Economico** (`/books`) | `computeIncomeStatement(rows, filter)` | Flat list of `4xxx` Income and `5xxx` Expenses, one line per account (no tree until accounts can be given a `parentCode`). Columns: `Istituzionale`, `Commerciale`, `Totale` (plus optional `Mensile` toggle showing Jan–Dec columns). Footer shows `Avanzo / Disavanzo d'esercizio`. Clicking any account opens `/books/accounts/$code` with active filters carried over. |
| **Stato Patrimoniale** (`/books/balance-sheet`) | `computeBalanceSheet(rows, asOfDate)` | As-of-`to` tree of `1xxx` Assets, `2xxx` Liabilities, `3xxx` Equity + auto-computed `Risultato d'esercizio (YTD)`. Header badge asserts `Attivo === Passivo + Netto` (`isBalanced: boolean`). |
| **Bilancio di Verifica** (`/books/trial-balance`) | `computeTrialBalance(rows)` | Flat accountant grid: `Codice |
| **Libro Giornale** (`/books/journal`) | `formatJournalEntries(entries)` | Reverse-chronological stream of posted `bk_journal_entries` with inline multi-leg DR/CR rows, entry number (`#2026-0042`), party link (`/directory/$partyId`), boat/course/fiscal tags, receipt #, and void/reversal badge linking to `/bookkeeping/operations/$opId`. |
| **Scheda Conto** (`/books/accounts/$code`) | `computeAccountRegister(opening, postings)` | Balance-over-time sparkline, opening balance row, chronological postings with running balance column, and—when `account.isLiquid === true` (`1000`, `1010`, `1030`)—inline reconciliation checkboxes (`reconciledAt`) + summary showing `Saldo contabile` vs `Saldo riconciliato`.

 |
| **Partite Aperte** (`/books/open-items`) | `computeOpenItemsSnapshot(items, asOfDate)` | Grouped tabs (`Crediti Soci 1200`, `Crediti Commerciali 1210`, `Istruttori 2010`, `Fornitori 2020`, `Enti 2040`, `Cauzioni 2050`), showing original, settled, open cents, due date, aging days, link to party profile, and 1-click settle action. |
| **Report Fiscali** (`/books/fiscal`) | Existing `computeCashBasisRendiconto` + `computeRegistroIvaMinori` | Italian ASD statutory views: Cash-basis & Accrual `Rendiconto` (with explicit liquid tie-out check) and L. 398/1991 `Registro IVA minori` (rendered when org has `regime-398` tag).

 |

---

#### 7. Excel (`.xlsx`) & Beancount Exports (`packages/core/src/bookkeeping/exports/`)

##### 7.1 Workers-Compatible Implementation

* Implement `packages/core/src/bookkeeping/exports/excel.ts` using a pure-TypeScript generator with zero native binaries (e.g., `exceljs` with `nodejs_compat` or `write-excel-file`) so it runs cleanly inside Cloudflare Workers and self-hosted Node runtimes.


* **Single source of truth:** `buildAccountantWorkbook(...)` consumes the exact same outputs from `statements.ts` and `books.ts` rendered by the UI—never duplicate SQL aggregations in the exporter.
* **Spreadsheet rules:**
* Numeric money cells written as `cents / 100` with number format `#,##0.00 €` (never pre-formatted strings).
* Date cells written as true Excel dates formatted `YYYY-MM-DD`.
* Total rows use native Excel `SUM(...)` formulas rather than hardcoded numbers.
* Every tabular sheet sets frozen top row (`ySplit: 1`), auto-filter across header columns, and sensible column widths.



##### 7.2 Export Payloads

1. **Full Accountant Workbook (`GET /api/rest/orgs/{orgSlug}/bookkeeping/exports/xlsx?scope=workbook&year=2026`):**
* Filename: `<orgSlug>-contabilita-2026.xlsx`.
* Sheets:
1. `Rendiconto_Cassa` — Cash-basis Italian ASD rendiconto + opening/closing cash & bank tie-out (`1000 + 1010 + 1030`).


2. `Conto_Economico` — Income statement (`Codice`, `Conto`, `Gruppo`, `Istituzionale`, `Commerciale`, `Totale`).
3. `Stato_Patrimoniale` — As-of-period-end Balance Sheet (`Codice`, `Conto`, `Sezione`, `Saldo`).
4. `Bilancio_Verifica` — Trial balance (`Codice`, `Conto`, `Saldo Iniziale`, `Dare`, `Avere`, `Saldo Finale`); income and expense accounts open the fiscal year at zero, and earlier years' result is one row, `Risultato esercizi precedenti`.
5. `Libro_Giornale` — Flat tabular export of every posted leg (`Data`, `N. Reg.`, `Codice Conto`, `Conto`, `Descrizione`, `Dare`, `Avere`, `Controparte`, `Natura Fiscale`, `Barca`, `Corso`, `ID Operazione`, `N. Ricevuta`, `Riconciliato`).
6. `Partite_Aperte` — Open receivables, payables, and deposits snapshot (`Tipo`, `Conto`, `Controparte`, `Data`, `Scadenza`, `Descrizione`, `Originale`, `Aperto`).
7. `Registro_IVA_Minori` — Included automatically when `hasTag(profile, "regime-398")`.






2. **Scoped Single-Sheet Exports:**
* `scope=income_statement | balance_sheet | trial_balance | journal | account_register | open_items | fiscal` — Respects all active URL filters (`from`, `to`, `fiscalNature`, `boatId`, `courseId`, `partyId`, `accountCode`).


3. **Directory & Balances Export (`GET /api/rest/orgs/{orgSlug}/directory/exports/xlsx`):**
* Filename: `<orgSlug>-rubrica-saldi-<YYYY-MM-DD>.xlsx`.
* Columns: `Nome`, `Tipo`, `Tag`, `Codice Fiscale`, `Partita IVA`, `Email`, `Telefono`, `Tessera Anno`, `Tipo Tessera`, `Ci deve (1200)`, `Ci deve Comm. (1210)`, `Dobbiamo Istr. (2010)`, `Dobbiamo Forn. (2020)`, `Dobbiamo Enti (2040)`, `Cauzioni (2050)`, `Saldo Netto`, `Accesso Dashboard`.


4. **Deterministic Beancount Export (`GET /api/rest/orgs/{orgSlug}/bookkeeping/exports/beancount?year=2026`):**
* Pure serializer in `packages/core/src/bookkeeping/exports/beancount.ts`.
* Emits `option "operating_currency" "EUR"`, `open` directives using `bk_accounts.beancountName`, and chronological `*` transactions with metadata (`op_id`, `party`, `fiscal_nature`, `boat`, `course`, `receipt`), giving treasurers and coding agents full local Fava/BQL compatibility with zero second source of truth.





---

#### 8. RBAC Extensions & oRPC API Surface

##### 8.1 RBAC Additions (`packages/core/src/rbac.ts`)

Add to the existing single policy table alongside Doc 3's rules:

| Action | `owner` (Treasurer) | `admin` (Secretary) | `member` (Instructor) | `auditor` |
| --- | --- | --- | --- | --- |
| `dir:read` | Yes | Yes | Pickers + own party only | Yes |
| `dir:manage` (create/edit parties) | Yes | Yes | No | No |
| `fleet:manage`, `courses:manage` (create/edit boats, courses; everyone reads them) | Yes | Yes | No | No |
| `dir:balances:read` (per-party AR/AP/net in Directory) | All parties | All parties | Own party only (`party.userId === actor.userId`) | All parties |
| `dir:staff_access:manage` | All roles | `member` & `auditor` only | No | No |
| `bk:books:read` (`/books/*` views) | Yes | No | No | Yes |
| `bk:reconcile` (toggle `reconciledAt`) | Yes | No | No | No |
| `bk:export` (`.xlsx` & `.beancount`) | All exports | Directory `.xlsx` only | No | All exports |

##### 8.2 New & Updated oRPC / REST Procedures (`packages/api/src/routers/`)

| Method & REST Path | Procedure | Purpose |
| --- | --- | --- |
| `GET /orgs/{orgSlug}/directory/parties` | `directory.listParties` | Filtered party list with aggregated `PartyBalanceSummary`, active membership, and dashboard access badge. |
| `POST /orgs/{orgSlug}/directory/parties` | `directory.createParty` | Create person or organization (`member`, `instructor`, `customer`, `supplier`, etc.). |
| `PATCH /orgs/{orgSlug}/directory/parties/{id}` | `directory.updateParty` | Update details, tags, `vatNumber`, contact info, archive status. |
| `POST /orgs/{orgSlug}/directory/parties/{id}/invite` | `directory.inviteStaff` | Create Better Auth org invite + `dir_party_invitations` link + send invite email. |
| `POST /orgs/{orgSlug}/directory/parties/{id}/link-user` | `directory.linkExistingUser` | Link existing org `member` to a `dir_parties` row. |
| `DELETE /orgs/{orgSlug}/directory/parties/{id}/link-user` | `directory.unlinkUser` | Undo a wrong link: clear `dir_parties.userId`, keep the `member` row and its role. |
| `PATCH /orgs/{orgSlug}/directory/parties/{id}/access` | `directory.updateStaffRole` | Change Better Auth `member.role` (enforces role ceiling & last-owner guard). |
| `DELETE /orgs/{orgSlug}/directory/parties/{id}/access` | `directory.revokeStaffAccess` | Remove Better Auth `member` row / cancel pending invite; clear `dir_parties.userId`. |
| `GET` / `POST /orgs/{orgSlug}/fleet/boats` | `fleet.listBoats` / `fleet.saveBoat` | The boats: ours or chartered, free tags, in use or retired. |
| `GET` / `POST /orgs/{orgSlug}/courses` | `courses.listCourses` / `courses.saveCourse` | The courses and their start dates. |
| `GET /orgs/{orgSlug}/directory/exports/xlsx` | `directory.exportExcel` | Stream filtered Directory + Balances `.xlsx` file. |
| `GET /orgs/{orgSlug}/bookkeeping/statements/party/{partyId}` | `bookkeeping.partyStatement` | Unified `PartyStatement` (AR, AP, Deposits, Net Position, RASD cap, History). Supersedes separate member/instructor endpoints. |
| `GET /orgs/{orgSlug}/bookkeeping/books/income-statement` | `bookkeeping.books.incomeStatement` | Filtered `Conto Economico` tree (+ optional monthly breakdown). |
| `GET /orgs/{orgSlug}/bookkeeping/books/balance-sheet` | `bookkeeping.books.balanceSheet` | As-of-date `Stato Patrimoniale` + balance verification. |
| `GET /orgs/{orgSlug}/bookkeeping/books/trial-balance` | `bookkeeping.books.trialBalance` | Period `Bilancio di Verifica` (`opening`, `debit`, `credit`, `closing`). |
| `GET /orgs/{orgSlug}/bookkeeping/books/journal` | `bookkeeping.books.journal` | Cursor-paginated `Libro Giornale` with dimension & text filters. |
| `GET /orgs/{orgSlug}/bookkeeping/books/accounts/{code}` | `bookkeeping.books.accountRegister` | Account postings with running balance, sparkline points, reconciliation status. |
| `POST /orgs/{orgSlug}/bookkeeping/books/reconcile` | `bookkeeping.books.reconcilePostings` | Batch set/clear `reconciledAt` on liquid account postings. |
| `GET /orgs/{orgSlug}/bookkeeping/books/open-items` | `bookkeeping.books.openItems` | Grouped open AR/AP/Deposit items with aging. |
| `GET /orgs/{orgSlug}/bookkeeping/exports/xlsx` | `bookkeeping.exports.xlsx` | Stream full multi-sheet Accountant Workbook or scoped single-sheet `.xlsx`. |
| `GET /orgs/{orgSlug}/bookkeeping/exports/beancount` | `bookkeeping.exports.beancount` | Stream deterministic `.beancount` ledger file for a fiscal year. |

*(Binary downloads return `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` with `Content-Disposition: attachment; filename="..."` via authenticated REST handler under `orgProcedure`.)*

---

#### 9. Delivery Plan Continuation (Slices 6–8)

Appended directly after Doc 4's Slices 1–5:

##### Slice 6 — Directory Hub, Unified Party Balances & Multi-Role Flows

* **Deliverables:** `0004_directory_and_books.sql`, `DirectoryService`, `computePartyStatement`, recipe #14 (`vendita_commerciale`), generalized `incasso_socio` (`1200`/`1210`), `iscrizione_corso` sailing-course rules, pure-netting support in `pagamento_istruttore`, `/directory` & `/directory/$partyId` UI, and simplified `/bookkeeping` hub with `+ Altre operazioni` drawer.
* **Verification (Vitest + Playwright):**
* **GS-21 (Instructor Rental + Lesson Netting):** Instructor rents boat (€75 AR on `1200`) and teaches 2 outings (€120 AP on `2010`) $\to$ `partyStatement` reports `receivableDueCents: 7500`, `payableDueCents: 12000`, `netPositionCents: -4500`, `nettableInstructorCents: 7500`. Posting `pagamento_istruttore` with €75 netting + €45 bank payout zeros both AR and AP and records €120 toward the €400/mo RASD cap.
* **GS-22 (Instructor as Course Student + Pure Zero-Cash Netting):** Same instructor enrolls in a €700 course (`1200`), then nets €120 of lesson pay (`2010`) with `netPayoutCents: 0` $\to$ AP drops to €0, course AR drops to €580, zero postings touch `1000`/`1010`.
* **GS-23 (Corporate Team-Building Invoice $\to$ Bank Transfer):** Company party (`kind: "organization"`, `tags: ["customer"]`) charged €1,220 via `vendita_commerciale` (`paidNow: false`) $\to$ `1210` AR €1,220, `4110` €1,000, `2030` €220; shows under Directory `Clienti` as `Ci deve €1,220`; bank transfer settlement via `incasso_socio` clears `1210` and issues zero institutional receipts.
* **Subledger-to-Ledger Property Test:** Across all seeded + golden scenarios, `partyStatement.summary` matches raw SQL sums of `bk_postings` for every `partyId`.



##### Slice 7 — Staff Dashboard Access from Directory

* **Deliverables:** `dir_party_invitations`, Better Auth `afterAcceptInvitation` auto-link hook, `inviteStaff` / `linkExistingUser` / `updateStaffRole` / `revokeStaffAccess` procedures, **Accesso Dashboard** tab in `/directory/$partyId`.
* **Verification:**
* Invite flow E2E: `owner` invites an instructor from Directory $\to$ badge reads `Invito in attesa` $\to$ invitee accepts link $\to$ `dir_parties.userId` links automatically $\to$ logging in as that instructor auto-selects them in `uscita_vela` and scopes their Directory view to their own statement.
* RBAC & safety tests: `admin` attempting to promote someone to `owner` returns 403; attempting to revoke the sole `owner` returns 409 (`LastOwnerError`); revoking an instructor removes workspace access while preserving all past `bk_postings` and `flt_boat_logs`.



##### Slice 8 — Fava-Baseline Books Workbench & Excel / Beancount Exports

* **Deliverables:** `packages/core/src/bookkeeping/books.ts`, `exports/excel.ts`, `exports/beancount.ts`, `books.*` & `exports.*` endpoints, `/bookkeeping/books/*` routes with shared URL filter bar and inline reconciliation.
* **Verification:**
* Accounting invariants: Trial Balance satisfies $\sum \text{Dare} = \sum \text{Avere}$ and $\sum \text{Saldo Finale} = 0$; Balance Sheet satisfies `isBalanced === true` (`Assets === Liabilities + Equity + YTD Net Result`) before and after fiscal year close.
* Reconciliation immutability test: toggling `reconciledAt` on `1010` succeeds; attempting to mutate `amountCents` on the same row fails with SQLite `ABORT`.
* Export tests: parse generated `.xlsx` buffer back in Vitest and assert sheet names, numeric cell types, `SUM` formula presence, and exact total tie-out with `computeTrialBalance` and `computeCashBasisRendiconto`; assert `.beancount` export parses cleanly with zero balance errors.
