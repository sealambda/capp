## 1. oRPC API Surface (`packages/api/src/routers/bookkeeping.ts`)

All procedures mount under `orgProcedure` (`/api/rest/orgs/{orgSlug}/...` and `/api/rpc`) and delegate to exactly one method on `BookkeepingService` or `DirectoryService`. Every mutating procedure requires `idempotencyKey: z.string().min(8)`.

| Method & REST Path | Procedure | Purpose |
| --- | --- | --- |
| `GET /orgs/{orgSlug}/directory/parties/resolve` | `directory.resolveParty` | Ranked party lookup (`displayName`, `birthYear`, `isActiveMember`, `lastActivityDate`). Returns `status: "exact" | "ambiguous" | "not_found"` for UI & AI voice disambiguation. |
| `GET /orgs/{orgSlug}/bookkeeping/pickers` | `bookkeeping.getPickers` | Active boats, open courses, expense accounts, federations. |
| `GET /orgs/{orgSlug}/bookkeeping/recipes` | `bookkeeping.listRecipes` | Returns active recipe metadata for dynamic form rendering; the forms read prices from `GET /orgs/{orgSlug}/bookkeeping/prices` (`bookkeeping.listPrices`). |
| `POST /orgs/{orgSlug}/bookkeeping/operations` | `bookkeeping.submitOperation` | Validates recipe input, runs compiler, either saves `draft` (AI/unprivileged) or posts atomically via `db.batch()`. Returns operation + plain-Italian 1-sentence confirmation `summaryIt`. |
| `POST /orgs/{orgSlug}/bookkeeping/operations/preview` | `bookkeeping.previewOperation` | Validates and compiles the same input as `submitOperation` under the same permissions, and returns the sentence and warnings it would produce. Writes nothing; the forms show it above their button. |
| `POST /orgs/{orgSlug}/bookkeeping/operations/{id}/approve` | `bookkeeping.approveDraft` | Re-validates & posts a `draft` operation. |
| `DELETE /orgs/{orgSlug}/bookkeeping/operations/{id}` | `bookkeeping.discardDraft` | Deletes a `draft` operation only. |
| `POST /orgs/{orgSlug}/bookkeeping/operations/{id}/void` | `bookkeeping.voidOperation` | Posts reversal entry & voids linked open items/receipts/side effects. |
| `POST /orgs/{orgSlug}/bookkeeping/credits/apply` | `bookkeeping.applyCredit` | Applies unallocated AR credit to open charges (allocations only, no journal entry). |
| `GET /orgs/{orgSlug}/bookkeeping/operations` | `bookkeeping.listOperations` | Filterable by `status` (`draft` for inbox), `recipeId`, `dateFrom/To`, `partyId`. |
| `GET /orgs/{orgSlug}/bookkeeping/statements/member/{partyId}` | `bookkeeping.memberStatement` | Open charges, unallocated credits, net balance, held deposits. |
| `GET /orgs/{orgSlug}/bookkeeping/statements/instructor/{partyId}` | `bookkeeping.instructorStatement` | Accrued outings, payouts/nettings, monthly €400 cap meter. |
| `GET /orgs/{orgSlug}/bookkeeping/receipts/{receiptId}` | `bookkeeping.getReceipt` | Structured receipt payload (+ HTML/PDF print view in `apps/web`). |
| `GET /orgs/{orgSlug}/bookkeeping/reports/rendiconto` | `bookkeeping.rendiconto` | `mode: "cash" | "accrual"`, `year`, institutional vs commercial columns + cash tie-out. |
| `GET /orgs/{orgSlug}/bookkeeping/reports/iva-minori` | `bookkeeping.registroIvaMinori` | Monthly/quarterly L. 398/1991 extract + €400k ceiling tracker. |
| `POST /orgs/{orgSlug}/bookkeeping/periods/{year}/close` | `bookkeeping.closePeriod` | Locks fiscal year against new postings and reversals. |

(Future MCP server in `packages/mcp` simply registers thin task-shaped tools — `log_sailing_outing`, `record_member_payment`, `record_membership`, `record_expense`, `resolve_party`, etc. — calling these exact `BookkeepingService` methods with `channel: "mcp_agent"` and returning `result.summaryIt`.)

## 2. Mobile-First UI Rules (`apps/web/src/routes/org/$orgSlug/bookkeeping/`)

* **Zero accounting jargon:** Never render account codes, "Dare/Avere", or "Journal Entry" anywhere in the UI.
* **Stock shadcn components, for now:** every control is a shadcn component at its own size (see `CONTRIBUTING.md`); on a touch screen the components themselves grow to 44px targets and 16px fields.
* **Segmented chips instead of dropdowns** (a shadcn `ToggleGroup`) wherever cardinality ≤ 6: boats `[B1..B5]`, card types `[UISP 50€ | FIV 80€ | Non prat. 20€]`, payment methods `[Bonifico | Contanti | POS]`.


* **Idempotency key per form mount:** Generate `crypto.randomUUID()` when the form opens and reuse it on retry taps so weak dock signal never double-posts.


* **Auto-defaults:** `uscita_vela` pre-selects `instructor` from `directory.getPartyByUserId(session.user.id)`; `incasso_socio` pre-checks open AR items FIFO and fills the total; `versamento_cassa_banca` shows current cash-box balance as a one-tap chip.
* **Draft Inbox (`inbox.tsx`):** Lists `status = "draft"` operations showing `summaryIt`, creator/channel badge (`AI` / `Staff`), and a single **Conferma e registra** button alongside **Modifica** / **Scarta**.

## 3. Ordered Delivery Plan (5 Vertical Slices)

Build strictly in this order; each slice follows `capp`'s 7-step feature vertical (`schema -> tenant repo -> RBAC -> core service -> oRPC -> UI -> tests`) and ships usable software.

### Slice 1 — Ledger Kernel, Directory Stub & Golden Test Suite

* **Deliverables:** `schema/directory.ts`, `schema/bookkeeping.ts`, migrations + SQLite triggers, `tenant/directory.ts`, `tenant/bookkeeping.ts`, `seed/sailing-club.ts`, `packages/core/src/bookkeeping/{types,ports,errors,primitives,recipes/*,service}.ts`.
* Verification (Vitest + real local D1/SQLite via `@cloudflare/vitest-pool-workers`):


* Automated test suite asserting exact postings, open-item balances, and cash tie-outs for all **20 Golden Scenarios (`GS-01` through `GS-20`)**.
* DB-trigger tests proving unbalanced batches, updates/deletes on posted entries, and writes into closed periods fail with SQLite `ABORT`.
* Idempotency test: duplicate key + same payload returns original op; duplicate key + mutated payload returns `409`.
* Cash cap test: cash payment of `100_000` cents (€1,000.00) is rejected; `99_999` succeeds.
* Cross-tenant isolation test: Org B actor requesting Org A operation/party/statement gets `403`/`404`.





### Slice 2 — Dock MVP (Member & Outing Operations)

* **Deliverables:** RBAC rules in `packages/core/src/rbac.ts`, oRPC routes (`directory.*`, `submitOperation`, `listOperations`, `memberStatement`), mobile UI for `uscita_vela`, `tesseramento`, `iscrizione_corso_patente`, `incasso_socio`, `noleggio_barca`, and `members.$partyId.tsx`.
* **Verification:**
* Playwright E2E test: instructor logs a 3-member `uscita_vela` (1 spot cash) -> member statement shows 0 for cash payer and €50 open for unpaid members -> secretary records partial bank payment -> balance updates accurately.
* RBAC test matrix: instructor cannot post another instructor's outing or override prices; non-member outing automatically splits 22% VAT onto `4110` + `2030`.



### Slice 3 — Receipts & Treasurer Month-End Close

* **Deliverables:** `receipts.ts` + printable receipt view (`/receipts/$receiptId`), remaining recipes (`spesa_generica`, `pagamento_istruttore` with netting, `pagamento_fornitore`, `versamento_cassa_banca`, `rimborso_socio`, `regolamento_pos`, `gestione_cauzione`, `riversamento_tessere`, `stralcio_credito`), `voidOperation`, `applyCredit`, `instructors.$partyId.tsx` (with €400/mo meter).
* **Verification:**
* Sequential gapless receipt numbering verified across concurrent/repeated posts and voids (`voided` receipt keeps its number).
* Youth-sport receipt test (`payer !== beneficiary`) renders both beneficiary details, payer CF, traceability label, VAT 2036 legend, and Art. 27-bis bollo legend.
* Voiding a charge with an active payment allocation fails with `DownstreamAllocationsExistError` until the payment is voided first.



### Slice 4 — Italian Fiscal Reports & Period Close

* **Deliverables:** `statements.ts` (`computeCashBasisRendiconto`, `computeAccrualRendiconto`, `computeRegistroIvaMinori`, per-boat/per-course extracts), `closePeriod`, `reports.tsx` with CSV/JSON export.
* **Verification:**
* Cross-year test (`GS-20`): 2026 charge paid in 2027 appears in 2026 accrual, 2027 cash-basis, and satisfies `Inflows - Outflows === Δ(1000 + 1010 + 1030)`.
* `GS-15` commercial sale produces exact 50% L. 398/1991 VAT payable and 3% IRES base when `regime-398` tag is present.
* Closing FY 2026 blocks both new 2026 postings and voids of 2026 operations.



### Slice 5 — Draft Inbox & AI / Voice Tool Surface

* **Deliverables:** `inbox.tsx` (`approveDraft`, `discardDraft`), `directory.resolveParty` disambiguation contract, `summaryIt` spoken-sentence generator for all 13 recipes, MCP tool adapter (`packages/mcp` or API endpoint using `channel: "mcp_agent"`).
* **Verification:**
* Integration test: `owner` submitting via `channel: "mcp_agent"` creates a `draft` with zero ledger postings until `approveDraft` is called via `channel: "ui"`.
* Disambiguation test: two members named `"Marco"` return `status: "ambiguous"` with both candidates and create zero records.
