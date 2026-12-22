# Product

<!-- impeccable:product-schema 1 -->

Facts marked _(owner)_ were confirmed by the project owner on 2026-12-20. Everything else is read
from the code and the spec in `docs/bookkeeping/`.

## Platform

web

## Users

Staff of Italian amateur sailing clubs (ASD), plus the club's members. Staff are mostly volunteers
with no accounting training _(owner)_. No single user wins a conflict: each role gets its own view
_(owner)_.

- **Instructor** (role `instructor`): on a phone at the dock, right after an outing, often with a
  weak signal. Logs who was aboard and who paid; follows their own reimbursements. Has the personal
  area only, with the outing to log first.
- **Secretary** (role `admin`): enrolments, membership cards, recording payments.
- **Treasurer** (role `owner`): confirms drafts, reconciles the bank, reads the books, exports.
- **Auditor** (role `auditor`): reads everything, changes nothing.
- **Member or parent** (role `member`): on their own phone. Joins, renews, uploads a medical
  certificate, sees their own card. Has the personal area only, never the staff screens; a parent
  opens it for each of their children.
- **Outside accountant**: checks the books _(owner)_. Works from the exports, not from the app.

## Product Purpose

capp runs a sports club's administration: members and their cards, courses, the fleet, and the
club's books. Staff record what happened (an outing, an enrolment, a payment) and the journal,
statements and fiscal reports follow from it.

It works when an untrained volunteer can enter data correctly without help, and the accountant can
check the result without re-keying anything _(owner)_.

## Positioning

- **Now:** Italian sailing ASDs. **Later:** other kinds of sports clubs, and other countries. The
  product is modular so that both can be added _(owner)_.
- **Mechanism:** a real double-entry ledger that staff never see as one. They pick an event; the
  system compiles the postings, and the database refuses an unbalanced or edited entry.
- A desk review of similar Italian products on 2026-12-20 (public help pages only) found
  single-entry movements or accounting packages without this event layer. That is research, not a
  tested claim: do not turn it into marketing copy.

## Operating Context

- **Fiscal setting:** Italian ASD under L. 398/1991, with the simplified VAT register, a cash-basis
  annual report, a cash-payment limit, and a €400 monthly meter on instructor reimbursements.
- **Season cycle:** membership cards are issued per season and per card type. Federation card
  numbers are recorded, not transmitted.
- **At the dock:** a phone and a weak signal, so a repeated tap must never post twice.
- **Month end:** the treasurer confirms drafts, ticks off the bank statement, and sends the
  accountant an Excel workbook or a Beancount file.
- **Languages:** the interface ships in English and Italian. The domain terms are Italian.
- **Agent tools:** an AI agent can prepare operations, but only as drafts that a person confirms.

## Capabilities and Constraints

Built, as of commit `56eaa79`:

- Bookkeeping: event forms, drafts and approval, voiding, receipts, per-person statements, the
  books (journal, trial balance, balance sheet, fiscal registers, open items), exports.
- Directory of people and organizations, with what each owes and is owed.
- Memberships: card types, requests, medical certificates. A member portal and a public join page.
- Fleet, courses, prices, organization settings, API keys. Sign-in by email link or password.

Constraints that future work must keep:

- Data entry never shows debits, credits or account codes. That vocabulary belongs to the books
  area, for the treasurer and the accountant.
- A posted operation is never edited. A correction is a void plus a new operation.
- Sailing and courses are modules a club switches on. The shell must not assume either.
- Italian fiscal rules must stay separable, because other countries are planned _(owner)_.
- Terms in use: "Uscita in barca", "A bordo", "Ci deve / Dobbiamo", "Registra", "Libri contabili",
  "Partite aperte", "Rendiconto".

Not built, and not decided: online payment, e-invoicing, a calendar with attendance, messages to
members, an accessibility standard.

## Brand Commitments

The name is "capp", lowercase, with a logo component at `apps/web/src/components/logo.tsx`.
Whether the name is final, and any voice or visual identity, has not been decided.

## Evidence on Hand

- The spec: `docs/bookkeeping/01` to `05`.
- A seeded demo club (`pnpm dev` seeds it) with demo staff accounts listed in `README.md`.
- A design critique of the staff screens from 2026-12-20, under `.impeccable/critique/`.

Absent, and not to be invented: testimonials, customer names, usage numbers, pricing or plans. The
landing page copy still describes a generic multi-team workspace and is not the product's pitch.

## Product Principles

1. **Entry is for volunteers.** Plain events in the club's own words; no accounting terms on the
   way in.
2. **One view per role.** Each role gets a screen built for its job, not a trimmed copy of the
   treasurer's.
3. **The accountant checks, never re-keys.** Whatever staff enter must come out as records an
   accountant can verify.
4. **Sailing first, modular always.** Nothing sport-specific or country-specific in the shell.
