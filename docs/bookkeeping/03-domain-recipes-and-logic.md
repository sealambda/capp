## 1. The Primitives (`packages/core/src/bookkeeping/primitives.ts`)

Every recipe compiles strictly into an ordered list of calls to these primitives, made through the book (`recipes/book.ts`). No raw debits/credits exist outside this file.

| Primitive | Postings Emitted | Subledger Side Effects |
| --- | --- | --- |
| **`charge`** | `DR 1200` (institutional) or `DR 1210` (commercial) for `gross`; `CR` each of the price's federation shares on `2040` and its party, and the income account for the rest (a discount lowers the rest, never a share). A supplier's share is no part of the charge: it is one `accrual` more (`DR 5070`, `CR 2020`), for its full amount whatever is charged, commercial sales included. If `fiscalNature === "commercial"` and `vatRateBps > 0`: `net = Math.round((gross * 10000) / (10000 + vatRateBps))`, `vat = gross - net` -> `CR commercialAccount net`, `CR 2030 vat`. | Creates 1 AR `OpenItem` (`direction: "receivable"`) with `categorySplits` recording each credit leg's `(accountId, fiscalNature, boatId, courseId, amountCents)`. |
| **`payment_received`** | Liquid asset account: `cash -> 1000`, `bank_transfer | check -> 1010`, `pos_card | satispay | stripe -> 1030`. If `feeCents > 0`: `DR asset (amount - feeCents)`, `DR 5060 feeCents`; else `DR asset amount`. `CR counterAccount` (`1200` or `1210` default; `2050` for security deposit). | Creates `Allocation` rows (`cash_payment | bank_payment | pos_payment`) for `settles[]`. Enforces `cash < cashLimitCents` (99,999). Triggers `Receipt` when `counterAccount === "1200"`. |
| **`accrual`** | `DR expenseAccount amount` (if `!hasTag(profile, "regime-398")` and `inputVatCents > 0`, splits `DR 1300 inputVatCents` + `DR expenseAccount net`); `CR payableAccount` (`2010` instructor, `2020` supplier, `2040` federation). | Creates 1 AP `OpenItem` (`direction: "payable"`) with `categorySplits`. |
| **`payment_made`** | `DR counterAccount amount` (`2010`/`2020`/`2040` payable, `5xxx` direct expense, `1200` refund, or `2050` deposit return); `CR 1000` (cash) or `CR 1010` (bank). | Enforces cash limit. Creates AP `Allocation`s if settling `2010`/`2020`. |
| **`transfer`** | If `feeCents > 0`: `DR toAccount (amount - feeCents)`, `DR 5060 feeCents`, `CR fromAccount amount`; else `DR toAccount amount`, `CR fromAccount amount`. | Creates optional AR/AP `Allocation`s (`credit_note`, `netting`, `write_off`). |
| **`opening`** | `DR`/`CR` the control account (`1200`, `1210`, `2010`, `2020`, `2040`), the other side on `3000`. | Creates 1 `OpenItem` whose `categorySplits` name the income or expense it was for, although neither is posted; none for a credit or a federation's part. |

## 2. Recipe Registry (`packages/core/src/bookkeeping/recipes/registry.ts`)

Every recipe is one TypeScript object, in its current form only (a raised `version` sends drafts saved before it back to be saved again), with its `fields`, `effects` and `rules` as data and one function, `post(input, book)`, that writes it. `post` is plain TypeScript, typed from the fields, and only moves money through the `book`: it reads no clock and no database.

| `recipeId` | Fields (Zod validated) | Primitives Emitted | Side Effects & Key Rules |
| --- | --- | --- | --- |
| `membership` | `member`, `date`, `seasonYear`, `cards[]` (the organization's own active card types, `mem_card_types`), `paidNow`, `paymentMethod?`, `payer?` | `charge(tessera, {cardType})` per card + conditional `payment_received` | Unique active membership per `(member, seasonYear, card)`. Creates `dir_memberships`. |
| `course_enrollment` | `member`, `course`, `variant?` (from the course template's `variants`), `date`, `overrideAmount?`, `overrideReason?` | `charge` at `overrideAmount`, else the price linked to the `variant`, else the course's own amount, else the course's linked price, giving amount, account and shares | Warns without an active membership on `date`, or when the same person was already charged for the same course and variant. Creates `crs_enrollments`, and the template's `includedOutings` in `crs_outing_credits`, once per person and course. A course paid in two halves is enrolled in twice: without a variant for the first half, with one for the second. |
| `member_payment` | `party`, `date`, `amountCents`, `method`, `providerFeeCents?`, `payer?`, `allocations?` (defaults FIFO), `externalRef?` | `payment_received` | `sum(allocations) <= amountCents`; excess stays unallocated credit on AR. |
| `outing` | `date`, `boat`, `instructor`, `reimbursement?` (optional price tagged `rimborso-uscita`), `reimbursementOverride?`, `participants?[{party, included?, paidCash, overrideAmount?, overrideReason?}]` (`0..50`), `notes?` | Per participant not `included`: `charge(uscita, {headcount})`, the headcount being everyone aboard, + conditional `payment_received(cash)`; plus conditional `accrual` at the `reimbursement` price | Unique participants. `included` posts nothing (the course already paid for it) and takes one outing from `crs_outing_credits`, refused when none is left. An outing where everyone is `included` and nobody is reimbursed has nothing to post, and is refused. Non-members auto-route to `commercial` (`1210`/`4110`/`2030`). Creates `flt_boat_logs`. |
| `boat_rental` | `party`, `boat`, `date`, `overrideAmount?`, `overrideReason?`, `depositCents?`, `depositMethod?` | `charge(noleggio, {role: pricingRole(party)})` + conditional `payment_received(counterAccount: "2050", generateReceipt: false)` | Instructor pays €75, member €150, non-member commercial + 22% VAT. |
| `expense` | `date`, `supplier?`, `expenseAccountCode`, `amountCents`, `fiscalNature`, `boat?`, `paidNow`, `paymentMethod?`, `invoiceRef?`, `notes` | If `paidNow`: `payment_made(counterAccount: expenseAccountCode)`; else `accrual(payableAccount: "2020")` | `supplier` required when `paidNow === false`. |
| `instructor_payment` | `instructor`, `date`, `apAllocations[]`, `arNettingAllocations?[]`, `method?` | Conditional `transfer(from: "1200", to: "2010", kind: "netting")` of what overlaps + `payment_made(counterAccount: "2010")` or `payment_received` of what is left on either side | No `method` when they net out in full. Returns non-blocking warning if `monthSettledGross > 40_000` (€400/mo RASD cap). |
| `supplier_payment` | `supplier`, `date`, `apAllocations[]`, `method`, `externalRef?` | `payment_made(counterAccount: "2020")` | Settles `2020` AP open items. |
| `supplier_reduction` | `supplier`, `date`, `reductions[]`, `amountCents?`, `reason` | `transfer(from: the expense behind each item, to: "2020", kind: "credit_note")` | Less is owed than was booked: a student who dropped out before the partner school did anything, an invoice lower than expected. Keeps each item's nature, boat and course. |
| `cash_deposit` | `date`, `amountCents`, `notes?` | `transfer(from: "1000", to: "1010")` | Internal cash deposit. |
| `member_refund` | `party`, `date`, `incomeAccountCode`, `amountCents`, `refundNow`, `method?`, `reason` | `transfer(from: "1200", to: incomeAccountCode, kind: "credit_note")` + conditional `payment_made(counterAccount: "1200")` | Handles post-payment refunds & partial credit notes. Institutional income accounts only: a commercial sale carries VAT, so it is voided instead. |
| `card_payout` | `date`, `provider`, `grossCents`, `batchFeeCents?` | `transfer(from: "1030", to: "1010", feeCents: batchFeeCents)` | Clears POS/App batch payout to bank. |
| `deposit_release` | `party`, `boat`, `date`, `returnCents`, `forfeitCents`, `method?`, `reason?` | Conditional `payment_made(counterAccount: "2050")` + conditional `transfer(from: "4220", to: "2050")` (`DR 2050, CR 4220`) | `returnCents + forfeitCents > 0`, `<= heldDeposit(party, boat)`. |
| `federation_remittance` | `federation`, `date`, `amountCents`, `notes` | `payment_made(counterAccount: "2040", method: "bank_transfer")` | Forwards collected UISP/FIV fees. |
| `write_off` | `party`, `date`, `openItems[]`, `boardResolutionRef` | `transfer(from: "1200", to: "5090", kind: "write_off")` | Writes off uncollectable AR; excluded from cash-basis report. |
| `opening_balances` | `date`, `lines[{party, balance, amountCents, accountCode?, vatRateBps?, description}]` (`1..90`) | `opening` per line | Recorded by an import ([import.md](../import.md)). Refused for a party that already has opening balances. |

*(Plus one non-ledger maintenance action: `applyCredit(partyId, allocations[])` which inserts `Allocation` rows from an existing unallocated AR payment onto open charges with **zero** new journal entries — covers GS-11 Step 2.)*

## 3. Seed Data: Jurisdiction Baseline & Optional Sailing Starter Pack (`packages/db/src/seed/`)

`seedOrganization` seeds the mandatory Italian ASD baseline for every new tenant: these exact **27 accounts**, one generic base `CLUB` membership card type (`Quota associativa`), and three sport-agnostic consent purposes. Club-specific federations, card types, prices, sample fleet, and sample course templates live in the opt-in sailing starter pack (`seedSailingStarterPack`, opted into via `metadata.starterPack === "it-sailing"` and used for demo/test tenants).

* **Liquid Assets (`isLiquid: true`):** `1000` Cassa contanti, `1010` Banca c/c, `1030` Transitorio POS / App
* **Receivables (`subledgerKind: "ar"`):** `1200` Crediti verso soci, `1210` Crediti verso clienti commerciali
* **Tax Asset (ordinary regime only):** `1300` IVA a credito
* **Liabilities:** `2010` Debiti verso istruttori e volontari (`ap`), `2020` Debiti verso fornitori (`ap`), `2030` IVA a debito (`none`, `commercial`), `2040` Debiti verso enti affilianti (`ap`), `2050` Depositi cauzionali ricevuti (`deposit`)
* **Equity:** `3000` Fondo comune / Risultati portati a nuovo
* **Institutional Income (`institutional`):** `4010` Quote associative, `4020` Corrispettivi corsi patente, `4030` Corrispettivi uscite e corsi vela, `4040` Corrispettivi noleggio barche soci, `4220` Proventi vari e rimborsi danni
* **Commercial Income (`commercial`):** `4110` Ricavi commerciali (uscite/noleggi terzi), `4120` Ricavi commerciali (sponsorizzazioni/pubblicità)
* **Expenses (`institutional` default):** `5010` Rimborsi istruttori e volontari, `5020` Personale dipendente e contributi, `5030` Affiliazioni e assicurazioni, `5040` Manutenzione, ormeggi e materiali barche, `5050` Sede, utenze e spese amministrative, `5060` Commissioni bancarie e POS, `5070` Servizi di scuole e fornitori partner (suppliers' shares of prices), `5090` Perdite su crediti

**Shares of a price.** A price says who else gets a part of it, as a fixed amount per party. The party's tag decides what that means: a `federation` (it wins when a party is both) is paid through the club, a `supplier` is a cost of the club. A supplier's share is owed from the charge on, per person, and is settled like any supplier bill (`supplier_payment`) or taken back (`supplier_reduction`). Only officers and auditors see suppliers' shares.

Optional starter-pack **2026 prices** (`bk_prices`, `validFrom: "2026-01-01"`, amounts in cents), each under its own code. They only start an opting-in organization off: the treasurer adds or edits prices from the Prices tab.

* tag `tessera`, condition `cardType`: `TESSERA-CLUB-2026` = `2000`; `TESSERA-UISP-2026` = `3000` (share: `2040[UISP]: 1200` *placeholder*); `TESSERA-FIV-2026` = `3000` (share: `2040[FIV]: 2300` *placeholder*) (`4010`).
* tags `corso`, `patente` *(placeholders)*, the licence in two halves: `PAT-2026-PRIMA` = `45000` is the template's own price, `PAT-2026-ENTRO` = `25000` and `PAT-2026-OLTRE` = `55000` are its `variants` (`4020`).
* tags `corso`, `vela`, linked from the course templates and their variants: base `25000`, perfezionamento `30000`, avanzato `8000` a day for days 1–3 and `5000` from the 4th, spinnaker `20000` for members (condition `role: member`) and `10000` for instructors (`role: instructor`) (`4030`).
* tag `uscita`, condition `headcount`: `1` = `15000`, `2` = `7500`, `3` = `5000`, `4` = `5000` (`4030` / commercial `4110` @ 22%).
* tag `rimborso-uscita` *(placeholders)*, picked in the form, since the same boat goes out for a lesson one day and a cruise the next: `RIMBORSO-USCITA-2026-SCUOLA` = `4000`, `RIMBORSO-USCITA-2026-CROCIERA` = `6000` (`5010` / payable `2010`).
* tag `noleggio`, condition `role`: `member` = `15000`, `instructor` = `7500` (`4040`); `non_member` = `18300` (`4110` @ 22%).

## 4. Pure Report & Statement Algorithms (`packages/core/src/bookkeeping/statements.ts`)

1. **Member Statement (`computeMemberStatement`):**
* `openCharges`: active AR `OpenItem`s with `openCents = originalAmountCents - sum(activeAllocations)`.
* `unallocatedCreditCents`: sum of posted AR `payment_received` + `credit_note` amounts minus their active allocations.
* `netBalanceDueCents = sum(openCharges.openCents) - unallocatedCreditCents`. **Assert in tests:** equals ledger sum of `bk_postings` on `1200 + 1210` for `partyId`.
* `depositsHeldCents`: negated ledger sum of `2050` for `partyId` (shown separately, never netted).


2. **Instructor Statement (`computeInstructorStatement`):**
* Open AP `2010` items grouped by month/boat + `monthSettledGrossCents` (counts both `bank_payment`/`cash_payment` and `netting` allocations for the €400/mo RASD warning) + `ytdSettledGrossCents`.


3. **Cash-Basis *Rendiconto* (`computeCashBasisRendiconto(from, to)`):**
* **Inflows:** Active `Allocation`s with `allocationDate ∈ [from, to]` and `kind ∈ {cash_payment, bank_payment, pos_payment}` targeting AR open items, prorated across `openItem.categorySplits` using largest-remainder cent allocation (`allocateProportional(amount, splits)`). Add net change in unallocated AR advances (`Anticipi da soci`) and net `2050` movements (`Partite di giro / Cauzioni`).
* **Outflows:** Direct `payment_made` expense postings + active cash/bank AP `Allocation`s prorated across AP `categorySplits` + `5060` fee postings + `2040` payouts + cash refunds (`payment_made` debiting `1200`).
* **Hard Tie-Out Test:** `totalInflowsCents - totalOutflowsCents === closingLiquidCents - openingLiquidCents` across `1000 + 1010 + 1030`.


4. ***Registro IVA minori* (`computeRegistroIvaMinori(year)`):**
* Only active when `hasTag(profile, "regime-398")`.
* Groups posted `commercial` postings (`4110`, `4120`, `2030`) by calendar month and quarter: `imponibileCents`, `ivaIncassataCents`, `ivaDovutaForfaitCents = Math.round(ivaIncassataCents * 0.5)`, `ytdCommercialTotalCents` vs `40_000_000` (€400k ceiling), and `iresForfaitBaseCents = Math.round(ytdCommercialTotalCents * 0.03)`.


5. **Receipt Builder (`buildReceipt`):**
* Mandatory Italian fields (DM 28/03/2007): org header (`OrgProfilePort`), `formattedNumber` (`YYYY/NNNN`), `issueDate`, beneficiary name + `taxCode`, payer name + `taxCode` (when `payer !== beneficiary`), itemized lines + sport `"Vela"`, traceability line (`"Modalità di pagamento: Bonifico bancario – pagamento tracciabile"` vs `"Contanti – non detraibile ai fini IRPEF"`), VAT legend (`"Operazione fuori campo IVA ai sensi dell'art. 4, c. 4, D.P.R. 633/1972 – proroga al 01/01/2036 ex D.Lgs. 186/2025"`), and when `hasTag(profile, "bollo-exempt")`: `"Esente da imposta di bollo in modo assoluto ai sensi dell'art. 27-bis, Tabella B, D.P.R. 642/1972"`.



## 5. RBAC Policy Extension (`packages/core/src/rbac.ts`)

Extend `capp`'s single policy table using Better Auth's organization roles (`owner` = Treasurer, `admin` = Secretary, `member` = Instructor, plus optional `auditor` read-only role):

| Action | `owner` (Treasurer) | `admin` (Secretary) | `member` (Instructor) | `auditor` |
| --- | --- | --- | --- | --- |
| `bk:outing:post` | Yes | Yes | Own outings only (`input.instructor === actorPartyId`) | No |
| `bk:member_ops:post` (`membership`, `course_enrollment`, `member_payment`, `boat_rental`) | Yes | Yes | Draft only | No |
| `bk:treasury_ops:post` (`expense`, `instructor_payment`, `supplier_payment`, `supplier_reduction`, `cash_deposit`, `member_refund`, `card_payout`, `deposit_release`, `federation_remittance`, `write_off`) | Yes | Draft only | No | No |
| `bk:price:override` | Yes | Yes | No | No |
| `bk:draft:approve` | All drafts | `member_ops` & `outing` drafts | No | No |
| `bk:operation:void` | Any in open period | No | Own same-day `outing` (if no cash/allocs) | No |
| `bk:period:close` / `bk:prices:manage` | Yes | No | No | No |
| `bk:prices:read` | Yes | Yes | Yes | Yes |
| `bk:reports:read` | Yes | Member statements only | Own instructor statement only | Yes |

**AI / MCP invariant:** Whenever `actor.channel === "mcp_agent"` (or OAuth MCP token scope), `submitOperation` **always** saves as `status = "draft"`, never `posted`, even if the authenticated user is `owner`.
