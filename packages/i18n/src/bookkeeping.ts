import type { OperationSummary } from "@capp/core";
import { formatCurrency, formatDate } from "./format.ts";
import { m } from "./generated/messages.js";
import { getLocale, type Locale } from "./generated/runtime.js";

// Everything bookkeeping shows a person in words. `@capp/core` only knows recipe ids, field names
// and option values; a recipe, field or option added there fails this package's tests until it
// is named here.

type Options = { locale?: Locale };
type Label = (inputs: Record<string, never>, options?: Options) => string;

// Maps, not object lookups: keys come from data and must not reach `Object.prototype`.
const lookup = (labels: Record<string, Label>) => {
  const table = new Map(Object.entries(labels));
  const label = (key: string, options: Options = {}) => table.get(key)?.({}, options) ?? key;
  return Object.assign(label, { has: (key: string) => table.has(key) });
};

export const recipeTitle = lookup({
  membership: m.bk_recipe_membership,
  course_enrollment: m.bk_recipe_course_enrollment,
  member_payment: m.bk_recipe_member_payment,
  outing: m.bk_recipe_outing,
  boat_rental: m.bk_recipe_boat_rental,
  expense: m.bk_recipe_expense,
  instructor_payment: m.bk_recipe_instructor_payment,
  supplier_payment: m.bk_recipe_supplier_payment,
  supplier_reduction: m.bk_recipe_supplier_reduction,
  cash_deposit: m.bk_recipe_cash_deposit,
  member_refund: m.bk_recipe_member_refund,
  card_payout: m.bk_recipe_card_payout,
  deposit_release: m.bk_recipe_deposit_release,
  federation_remittance: m.bk_recipe_federation_remittance,
  write_off: m.bk_recipe_write_off,
  commercial_sale: m.bk_recipe_commercial_sale,
  outing_grant_adjustment: m.bk_recipe_outing_grant_adjustment,
  issue_federation_card: m.bk_recipe_issue_federation_card,
  opening_balances: m.bk_recipe_opening_balances,
  manual_entry: m.bk_recipe_manual_entry,
});

/** One line on what a recipe is for, where its name alone does not tell a volunteer. */
const recipeHints = new Map<string, Label>(
  Object.entries({
    instructor_payment: m.bk_recipe_hint_instructor_payment,
    supplier_reduction: m.bk_recipe_hint_supplier_reduction,
    cash_deposit: m.bk_recipe_hint_cash_deposit,
    member_refund: m.bk_recipe_hint_member_refund,
    card_payout: m.bk_recipe_hint_card_payout,
    deposit_release: m.bk_recipe_hint_deposit_release,
    federation_remittance: m.bk_recipe_hint_federation_remittance,
    write_off: m.bk_recipe_hint_write_off,
    outing_grant_adjustment: m.bk_recipe_hint_outing_grant_adjustment,
    issue_federation_card: m.bk_recipe_hint_issue_federation_card,
    manual_entry: m.bk_recipe_hint_manual_entry,
  }),
);
export const recipeHint = (recipeId: string, options: Options = {}) => recipeHints.get(recipeId)?.({}, options);

/** The label of a recipe field, by its name: the same name means the same thing in every recipe. */
export const fieldLabel = lookup({
  member: m.bk_field_member,
  date: m.bk_field_date,
  seasonYear: m.bk_field_season_year,
  cards: m.bk_field_cards,
  paidNow: m.bk_field_paid_now,
  paymentMethod: m.bk_field_payment_method,
  method: m.bk_field_payment_method,
  payer: m.bk_field_payer,
  course: m.bk_field_course,
  variant: m.bk_field_variant,
  price: m.bk_field_price,
  included: m.bk_field_included,
  creditBucket: m.bk_field_credit_bucket,
  parked: m.bk_field_parked,
  activityType: m.bk_field_activity_type,
  invoiceRequired: m.bk_field_invoice_required,
  enrollmentId: m.bk_field_enrollment_id,
  cancelEnrollment: m.bk_field_cancel_enrollment,
  creditRevocations: m.bk_field_credit_revocations,
  bucket: m.bk_field_bucket,
  count: m.bk_field_count,
  removals: m.bk_field_removals,
  revokeUnusedCount: m.bk_field_revoke_unused,
  convertUsedCount: m.bk_field_convert_used,
  unitValueCents: m.bk_field_unit_value,
  membershipId: m.bk_field_membership_id,
  issuancePrice: m.bk_field_issuance_price,
  externalCardNumber: m.bk_field_external_card_number,
  overrideAmount: m.bk_field_override_amount,
  overrideReason: m.bk_field_override_reason,
  party: m.bk_field_party,
  amountCents: m.bk_field_amount,
  providerFeeCents: m.bk_field_provider_fee,
  batchFeeCents: m.bk_field_provider_fee,
  allocations: m.bk_field_allocations,
  externalRef: m.bk_field_external_ref,
  boat: m.bk_field_boat,
  instructor: m.bk_field_instructor,
  reimbursement: m.bk_field_reimbursement,
  reimbursementOverride: m.bk_field_reimbursement_override,
  participants: m.bk_field_participants,
  paidCash: m.bk_field_paid_cash,
  notes: m.bk_field_notes,
  depositCents: m.bk_field_deposit,
  depositMethod: m.bk_field_deposit_method,
  supplier: m.bk_field_supplier,
  expenseAccountCode: m.bk_field_category,
  incomeAccountCode: m.bk_field_category,
  fiscalNature: m.bk_field_fiscal_nature,
  invoiceRef: m.bk_field_invoice_ref,
  apAllocations: m.bk_field_ap_allocations,
  reductions: m.bk_field_reductions,
  arNettingAllocations: m.bk_field_ar_netting,
  refundNow: m.bk_field_refund_now,
  reason: m.bk_field_reason,
  provider: m.bk_field_provider,
  grossCents: m.bk_field_gross,
  returnCents: m.bk_field_return,
  forfeitCents: m.bk_field_forfeit,
  federation: m.bk_field_federation,
  openItems: m.bk_field_open_items,
  boardResolutionRef: m.bk_field_board_resolution,
  customer: m.bk_field_customer,
  description: m.bk_field_description,
  totalCents: m.bk_field_total,
  vatRateBps: m.bk_field_vat_rate,
  dueDate: m.bk_field_due_date,
  narration: m.bk_field_narration,
  lines: m.bk_field_lines,
  accountCode: m.bk_field_account_code,
  side: m.bk_field_side,
  balance: m.bk_field_balance,
});

/** The label of a choice (payment method, fiscal nature, …), by its stored value. */
export const optionLabel = lookup({
  cash: m.bk_option_cash,
  bank_transfer: m.bk_option_bank_transfer,
  check: m.bk_option_check,
  pos_card: m.bk_option_pos_card,
  satispay: m.bk_option_satispay,
  stripe: m.bk_option_stripe,
  institutional: m.bk_option_institutional,
  commercial: m.bk_option_commercial,
  none: m.bk_option_none,
  debit: m.bk_option_debit,
  credit: m.bk_option_credit,
  owes_us: m.bk_option_owes_us,
  we_owe: m.bk_option_we_owe,
  paid_ahead: m.bk_option_paid_ahead,
  member: m.bk_option_member,
  instructor: m.bk_option_instructor,
  non_member: m.bk_option_non_member,
  "2200": m.bk_option_vat_22,
  "1000": m.bk_option_vat_10,
  "500": m.bk_option_vat_5,
  "400": m.bk_option_vat_4,
  "0": m.bk_option_vat_0,
  course: m.bk_option_activity_course,
  maintenance: m.bk_option_activity_maintenance,
  project: m.bk_option_activity_project,
  charter: m.bk_option_activity_charter,
});

/** What a price is for, by its use (`PRICE_USES` in core), or `other` for one only the club knows of. */
export const priceUseLabel = lookup({
  card: m.bk_price_use_card,
  cardIssuance: m.bk_price_use_card_issuance,
  course: m.bk_price_use_course,
  outing: m.bk_price_use_outing,
  parking: m.bk_price_use_parking,
  rental: m.bk_price_use_rental,
  reimbursement: m.bk_price_use_reimbursement,
  other: m.bk_price_use_other,
});

/** Whom or what a price applies to, from its conditions: the card, how many are on board, who rents. */
export function priceLabel(conditions: Record<string, string>, options: Options = {}): string {
  const { headcount, ...others } = conditions;
  const labels = Object.values(others).map((value) => optionLabel(value, options));
  if (headcount) labels.unshift(m.bk_price_headcount({ count: headcount }, options));
  return labels.join(", ");
}

/** Integer cents → "€12.50" / "12,50 €". */
export const formatCents = (cents: number, locale: string = getLocale(), currency = "EUR") =>
  formatCurrency(cents / 100, currency, locale);

/** A `YYYY-MM-DD` business date, which has no time zone: formatted as written. */
export const formatDay = (
  date: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
  locale: string = getLocale(),
) => formatDate(new Date(`${date}T00:00:00Z`), { ...options, timeZone: "UTC" }, locale);

type Helpers = {
  text: (key: string) => string;
  money: (key: string) => string;
  flag: (key: string) => boolean;
  date: string;
  options: Options;
};

const summaries = new Map<string, (values: Helpers) => string>(
  Object.entries({
    membership: ({ text, money, flag, options }: Helpers) =>
      (flag("paidNow") ? m.bk_summary_membership_paid : m.bk_summary_membership)(
        {
          cardType: text("cards"),
          seasonYear: text("seasonYear"),
          member: text("member"),
          amount: money("chargedCents"),
        },
        options,
      ),
    course_enrollment: ({ text, money, options }: Helpers) =>
      m.bk_summary_course_enrollment(
        { member: text("member"), course: text("course"), amount: money("chargedCents") },
        options,
      ),
    member_payment: ({ text, money, options }: Helpers) =>
      m.bk_summary_member_payment({ party: text("party"), amount: money("receivedCents") }, options),
    outing: ({ text, money, date, options }: Helpers) => {
      const count = Number(text("participants") || 0);
      if (count === 0) {
        return m.bk_summary_outing_no_participants(
          { date, boat: text("boat"), instructor: text("instructor") },
          options,
        );
      }
      const facts = {
        date,
        boat: text("boat"),
        instructor: text("instructor"),
        count: String(count),
        amount: money("chargedCents"),
        received: money("receivedCents"),
      };
      const included = text("included");
      return included
        ? m.bk_summary_outing_included({ ...facts, included }, options)
        : m.bk_summary_outing(facts, options);
    },
    boat_rental: ({ text, money, date, options }: Helpers) =>
      m.bk_summary_boat_rental(
        { boat: text("boat"), party: text("party"), date, amount: money("chargedCents") },
        options,
      ),
    expense: ({ text, money, options }: Helpers) =>
      m.bk_summary_expense(
        { amount: money("amountCents"), category: text("expenseAccountCode"), notes: text("notes") },
        options,
      ),
    instructor_payment: ({ text, money, options }: Helpers) =>
      Number(text("receivedCents") || 0) > 0
        ? m.bk_summary_instructor_payment_collected(
            { instructor: text("instructor"), received: money("receivedCents"), netted: money("movedCents") },
            options,
          )
        : Number(text("movedCents") || 0) > 0
          ? m.bk_summary_instructor_payment(
              { instructor: text("instructor"), paid: money("paidCents"), netted: money("movedCents") },
              options,
            )
          : m.bk_summary_instructor_payment_paid({ instructor: text("instructor"), paid: money("paidCents") }, options),
    commercial_sale: ({ text, money, options }: Helpers) =>
      m.bk_summary_commercial_sale(
        { amount: money("totalCents"), customer: text("customer"), description: text("description") },
        options,
      ),
    supplier_payment: ({ text, money, options }: Helpers) =>
      m.bk_summary_supplier_payment({ supplier: text("supplier"), amount: money("paidCents") }, options),
    supplier_reduction: ({ text, money, options }: Helpers) =>
      m.bk_summary_supplier_reduction(
        { supplier: text("supplier"), amount: money("movedCents"), reason: text("reason") },
        options,
      ),
    cash_deposit: ({ money, date, options }: Helpers) =>
      m.bk_summary_cash_deposit({ amount: money("movedCents"), date }, options),
    member_refund: ({ text, money, options }: Helpers) =>
      m.bk_summary_member_refund(
        { party: text("party"), amount: money("movedCents"), reason: text("reason") },
        options,
      ),
    outing_grant_adjustment: ({ text, money, options }: Helpers) =>
      m.bk_summary_outing_grant_adjustment(
        { party: text("party"), amount: money("chargedCents"), reason: text("reason") },
        options,
      ),
    issue_federation_card: ({ text, options }: Helpers) =>
      m.bk_summary_issue_federation_card(
        { party: text("party"), federation: text("federation"), number: text("externalCardNumber") },
        options,
      ),
    card_payout: ({ money, date, options }: Helpers) =>
      m.bk_summary_card_payout({ amount: money("movedCents"), date }, options),
    deposit_release: ({ text, money, options }: Helpers) =>
      m.bk_summary_deposit_release(
        { party: text("party"), boat: text("boat"), returned: money("paidCents"), kept: money("movedCents") },
        options,
      ),
    federation_remittance: ({ text, money, options }: Helpers) =>
      m.bk_summary_federation_remittance({ federation: text("federation"), amount: money("paidCents") }, options),
    write_off: ({ text, money, options }: Helpers) =>
      m.bk_summary_write_off({ party: text("party"), amount: money("movedCents") }, options),
    opening_balances: ({ text, money, date, options }: Helpers) =>
      m.bk_summary_opening_balances(
        { date, count: text("lines"), receivable: money("chargedCents"), payable: money("movedCents") },
        options,
      ),
    manual_entry: ({ text, money, options }: Helpers) =>
      m.bk_summary_manual_entry({ narration: text("narration"), amount: money("movedCents") }, options),
  }),
);

/** One plain sentence saying what an operation recorded: read on screen, or aloud by an assistant. */
export function summarizeOperation(summary: OperationSummary, options: Options = {}): string {
  const { values } = summary;
  const locale = options.locale ?? getLocale();
  const text = (key: string) => String(values[key] ?? "");
  const render = summaries.get(summary.recipeId);
  if (!render) return recipeTitle(summary.recipeId, options);
  return render({
    text,
    money: (key) => formatCents(Number(values[key] ?? 0), locale),
    flag: (key) => values[key] === true,
    date: text("date") ? formatDay(text("date"), { dateStyle: "long" }, locale) : "",
    options,
  });
}
