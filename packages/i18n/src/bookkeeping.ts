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
  tesseramento: m.bk_recipe_tesseramento,
  iscrizione_corso_patente: m.bk_recipe_iscrizione_corso_patente,
  incasso_socio: m.bk_recipe_incasso_socio,
  uscita_vela: m.bk_recipe_uscita_vela,
  noleggio_barca: m.bk_recipe_noleggio_barca,
  spesa_generica: m.bk_recipe_spesa_generica,
  pagamento_istruttore: m.bk_recipe_pagamento_istruttore,
  pagamento_fornitore: m.bk_recipe_pagamento_fornitore,
  storno_fornitore: m.bk_recipe_storno_fornitore,
  versamento_cassa_banca: m.bk_recipe_versamento_cassa_banca,
  rimborso_socio: m.bk_recipe_rimborso_socio,
  regolamento_pos: m.bk_recipe_regolamento_pos,
  gestione_cauzione: m.bk_recipe_gestione_cauzione,
  riversamento_tessere: m.bk_recipe_riversamento_tessere,
  stralcio_credito: m.bk_recipe_stralcio_credito,
  vendita_commerciale: m.bk_recipe_vendita_commerciale,
  scrittura_manuale: m.bk_recipe_scrittura_manuale,
});

/** One line on what a recipe is for, where its name alone does not tell a volunteer. */
const recipeHints = new Map<string, Label>(
  Object.entries({
    pagamento_istruttore: m.bk_recipe_hint_pagamento_istruttore,
    storno_fornitore: m.bk_recipe_hint_storno_fornitore,
    versamento_cassa_banca: m.bk_recipe_hint_versamento_cassa_banca,
    rimborso_socio: m.bk_recipe_hint_rimborso_socio,
    regolamento_pos: m.bk_recipe_hint_regolamento_pos,
    gestione_cauzione: m.bk_recipe_hint_gestione_cauzione,
    riversamento_tessere: m.bk_recipe_hint_riversamento_tessere,
    stralcio_credito: m.bk_recipe_hint_stralcio_credito,
    scrittura_manuale: m.bk_recipe_hint_scrittura_manuale,
  }),
);
export const recipeHint = (recipeId: string, options: Options = {}) => recipeHints.get(recipeId)?.({}, options);

/** The label of a recipe field, by its name: the same name means the same thing in every recipe. */
export const fieldLabel = lookup({
  member: m.bk_field_member,
  date: m.bk_field_date,
  seasonYear: m.bk_field_season_year,
  cardType: m.bk_field_card_type,
  cards: m.bk_field_cards,
  paidNow: m.bk_field_paid_now,
  paymentMethod: m.bk_field_payment_method,
  method: m.bk_field_payment_method,
  payer: m.bk_field_payer,
  course: m.bk_field_course,
  track: m.bk_field_track,
  price: m.bk_field_price,
  includedOutingsCreditCents: m.bk_field_included_outings_credit,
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
});

/** The label of a choice (payment method, card type, …), by its stored value. */
export const optionLabel = lookup({
  cash: m.bk_option_cash,
  bank_transfer: m.bk_option_bank_transfer,
  check: m.bk_option_check,
  pos_card: m.bk_option_pos_card,
  satispay: m.bk_option_satispay,
  stripe: m.bk_option_stripe,
  CLUB: m.bk_option_club,
  UISP: m.bk_option_uisp,
  FIV: m.bk_option_fiv,
  NON_PRATICANTE: m.bk_option_non_praticante,
  institutional: m.bk_option_institutional,
  commercial: m.bk_option_commercial,
  none: m.bk_option_none,
  debit: m.bk_option_debit,
  credit: m.bk_option_credit,
  member: m.bk_option_member,
  instructor: m.bk_option_instructor,
  non_member: m.bk_option_non_member,
  entro_motore: m.bk_track_entro_motore,
  entro_motore_vela: m.bk_track_entro_motore_vela,
  oltre_motore: m.bk_track_oltre_motore,
  oltre_motore_vela: m.bk_track_oltre_motore_vela,
  ext_entro_motore_to_entro_vela: m.bk_track_ext_em_emv,
  ext_entro_motore_to_oltre_motore: m.bk_track_ext_em_om,
  ext_entro_motore_to_oltre_vela: m.bk_track_ext_em_omv,
  ext_entro_vela_to_oltre_vela: m.bk_track_ext_emv_omv,
  ext_oltre_motore_to_oltre_vela: m.bk_track_ext_om_omv,
  "2200": m.bk_option_vat_22,
  "1000": m.bk_option_vat_10,
  "500": m.bk_option_vat_5,
  "400": m.bk_option_vat_4,
  "0": m.bk_option_vat_0,
});

/** Whom or what a price applies to, from its conditions: the card, how many are on board, who rents. */
export function priceLabel(conditions: Record<string, string>, options: Options = {}): string {
  const { headcount, ...others } = conditions;
  const labels = Object.values(others).map((value) => optionLabel(value, options));
  if (headcount) labels.unshift(m.bk_price_headcount({ count: headcount }, options));
  return labels.join(", ");
}

/** Integer cents → "€12.50" / "12,50 €". */
export const formatCents = (cents: number, locale: string = getLocale()) => formatCurrency(cents / 100, "EUR", locale);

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
    tesseramento: ({ text, money, flag, options }: Helpers) => {
      const rawCards = text("cards") || text("cardType");
      const cardLabel = rawCards
        .split(",")
        .filter(Boolean)
        .map((code) => optionLabel(code, options))
        .join(" + ");
      return (flag("paidNow") ? m.bk_summary_tesseramento_paid : m.bk_summary_tesseramento)(
        {
          cardType: cardLabel,
          seasonYear: text("seasonYear"),
          member: text("member"),
          amount: money("chargedCents"),
        },
        options,
      );
    },
    iscrizione_corso_patente: ({ text, money, options }: Helpers) =>
      m.bk_summary_iscrizione_corso_patente(
        { member: text("member"), course: text("course"), amount: money("chargedCents") },
        options,
      ),
    incasso_socio: ({ text, money, options }: Helpers) =>
      m.bk_summary_incasso_socio({ party: text("party"), amount: money("receivedCents") }, options),
    uscita_vela: ({ text, money, date, options }: Helpers) => {
      const count = Number(text("participants") || 0);
      if (count === 0) {
        return m.bk_summary_uscita_vela_no_participants(
          { date, boat: text("boat"), instructor: text("instructor") },
          options,
        );
      }
      return m.bk_summary_uscita_vela(
        {
          date,
          boat: text("boat"),
          instructor: text("instructor"),
          count: String(count),
          amount: money("chargedCents"),
          received: money("receivedCents"),
        },
        options,
      );
    },
    noleggio_barca: ({ text, money, date, options }: Helpers) =>
      m.bk_summary_noleggio_barca(
        { boat: text("boat"), party: text("party"), date, amount: money("chargedCents") },
        options,
      ),
    spesa_generica: ({ text, money, options }: Helpers) =>
      m.bk_summary_spesa_generica(
        { amount: money("amountCents"), category: text("expenseAccountCode"), notes: text("notes") },
        options,
      ),
    pagamento_istruttore: ({ text, money, options }: Helpers) =>
      Number(text("receivedCents") || 0) > 0
        ? m.bk_summary_pagamento_istruttore_collected(
            { instructor: text("instructor"), received: money("receivedCents"), netted: money("movedCents") },
            options,
          )
        : m.bk_summary_pagamento_istruttore(
            { instructor: text("instructor"), paid: money("paidCents"), netted: money("movedCents") },
            options,
          ),
    vendita_commerciale: ({ text, money, options }: Helpers) =>
      m.bk_summary_vendita_commerciale(
        { amount: money("totalCents"), customer: text("customer"), description: text("description") },
        options,
      ),
    pagamento_fornitore: ({ text, money, options }: Helpers) =>
      m.bk_summary_pagamento_fornitore({ supplier: text("supplier"), amount: money("paidCents") }, options),
    storno_fornitore: ({ text, money, options }: Helpers) =>
      m.bk_summary_storno_fornitore(
        { supplier: text("supplier"), amount: money("movedCents"), reason: text("reason") },
        options,
      ),
    versamento_cassa_banca: ({ money, date, options }: Helpers) =>
      m.bk_summary_versamento_cassa_banca({ amount: money("movedCents"), date }, options),
    rimborso_socio: ({ text, money, options }: Helpers) =>
      m.bk_summary_rimborso_socio(
        { party: text("party"), amount: money("movedCents"), reason: text("reason") },
        options,
      ),
    regolamento_pos: ({ money, date, options }: Helpers) =>
      m.bk_summary_regolamento_pos({ amount: money("movedCents"), date }, options),
    gestione_cauzione: ({ text, money, options }: Helpers) =>
      m.bk_summary_gestione_cauzione(
        { party: text("party"), boat: text("boat"), returned: money("paidCents"), kept: money("movedCents") },
        options,
      ),
    riversamento_tessere: ({ text, money, options }: Helpers) =>
      m.bk_summary_riversamento_tessere({ federation: text("federation"), amount: money("paidCents") }, options),
    stralcio_credito: ({ text, money, options }: Helpers) =>
      m.bk_summary_stralcio_credito({ party: text("party"), amount: money("movedCents") }, options),
    scrittura_manuale: ({ text, money, options }: Helpers) =>
      m.bk_summary_scrittura_manuale({ narration: text("narration"), amount: money("movedCents") }, options),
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
