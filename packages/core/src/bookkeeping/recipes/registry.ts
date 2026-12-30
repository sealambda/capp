import { ValidationError } from "../../errors.ts";
import { ACCOUNT, OUTGOING_METHODS } from "../primitives.ts";
import { PAYMENT_METHODS } from "../types.ts";
import { type Cond, defineRecipe, type Field, type Recipe } from "./schema.ts";

// Every operation a person can record, each in its current form only: what is posted
// never reads its recipe again. Raise `version` when a change means a saved draft can no longer be
// approved as it is: whoever approves it is then asked to open it and save it again.
//
// Prices live in the database (`bk_prices`): a recipe names the tag it draws from, and the facts
// a price's conditions are matched against.

const date = { type: "date" } as const satisfies Field;
const party = { type: "party" } as const satisfies Field;
const boat = { type: "boat" } as const satisfies Field;
const money = { type: "money" } as const satisfies Field;
const text = { type: "text" } as const satisfies Field;
const optionalText = { type: "text", optional: true } as const satisfies Field;
const instructor = { type: "party", tag: "instructor" } as const satisfies Field;
const supplier = { type: "party", tag: "supplier" } as const satisfies Field;
const paymentMethod = { type: "enum", options: PAYMENT_METHODS } as const satisfies Field;
const outgoingMethod = { type: "enum", options: OUTGOING_METHODS } as const satisfies Field;
const vatRateBps = {
  type: "enum",
  options: ["2200", "1000", "500", "400", "0"],
  optional: true,
} as const satisfies Field;
const override = {
  overrideAmount: { type: "money", override: true, optional: true },
  overrideReason: { type: "text", optional: true, when: { path: "overrideAmount" } },
} as const satisfies Record<string, Field>;

const is = (path: string, value: boolean): Cond => ({ path, is: value });

/** Every recipe, in the order the dashboard shows them. */
export const RECIPES: readonly Recipe[] = [
  defineRecipe({
    recipeId: "membership",
    version: 1,
    category: "member_ops",
    fields: {
      member: party,
      date,
      seasonYear: { type: "int", min: 2000, max: 2100 },
      // Cards of one season are bought together or added later.
      cards: { type: "cards", price: { tag: "tessera", condition: "cardType" } },
      paidNow: { type: "boolean" },
      paymentMethod: { ...paymentMethod, when: is("paidNow", true) },
      payer: { type: "payer", optional: true, when: is("paidNow", true) },
    },
    post({ member, cards, paidNow, paymentMethod, payer }, book) {
      const charges = cards.map((cardType) => {
        const price = book.price("tessera", { cardType });
        return book.charge({ party: member, price, routing: "institutional", description: price.name });
      });
      if (paidNow) book.receive({ party: member, method: paymentMethod, settles: charges, receipt: true, payer });
    },
    effects: [{ effect: "membership", party: "member", seasonYear: "seasonYear", cards: "cards" }],
    rules: [{ rule: "unique_membership", party: "member", seasonYear: "seasonYear", cards: "cards" }],
  }),

  // Any course, with optional tenant-configured variants; who holds no card is only pointed out. A course
  // paid in two halves is enrolled in twice: the course's own price first, then the variant chosen later.
  // Version 3: outings included in a course are counted, no longer a sum of money typed here.
  defineRecipe({
    recipeId: "course_enrollment",
    version: 3,
    module: "activity:courses",
    category: "member_ops",
    fields: {
      member: party,
      course: { type: "course" },
      variant: { type: "course_variant", course: "course", optional: true, prominent: true },
      date,
      overrideAmount: { ...override.overrideAmount, prominent: true },
      overrideReason: override.overrideReason,
    },
    post({ member, course, variant, overrideAmount }, book) {
      const { name, defaultAccountCode } = book.course(course);
      // One price says it all (amount, account, shares), whatever is charged in the end.
      const { price, amountCents } = book.courseCost(course, member, variant);
      book.charge({
        party: member,
        price,
        amountCents: overrideAmount ?? amountCents,
        incomeAccount: price?.defaultAccountCode ?? defaultAccountCode ?? undefined,
        routing: "institutional",
        description: name,
        course,
      });
    },
    effects: [{ effect: "enrollment", party: "member", course: "course", variant: "variant" }],
    rules: [
      { rule: "active_membership", party: "member" },
      { rule: "new_enrollment", party: "member", course: "course", variant: "variant" },
    ],
  }),

  defineRecipe({
    recipeId: "member_payment",
    version: 1,
    category: "member_ops",
    fields: {
      party,
      date,
      amountCents: money,
      method: paymentMethod,
      providerFeeCents: { type: "money", optional: true },
      payer: { type: "payer", optional: true },
      allocations: { type: "allocations", party: "party", direction: "receivable", optional: true },
      externalRef: optionalText,
    },
    post({ party, amountCents, method, providerFeeCents, payer, allocations, externalRef }, book) {
      book.receive({
        party,
        method,
        amountCents,
        feeCents: providerFeeCents,
        // Whatever the allocations leave over stays on the member as credit.
        settles: allocations ? book.claims(allocations) : book.oldestFirst(party),
        receipt: true,
        payer,
        externalRef,
      });
    },
  }),

  // Version 2: typed outing credit buckets, optional activityType/course, and member-only parking.
  defineRecipe({
    recipeId: "outing",
    version: 2,
    module: "activity:sailing",
    category: "outing",
    ownerField: "instructor",
    fields: {
      date,
      boat,
      instructor,
      activityType: {
        type: "enum",
        options: ["course", "maintenance", "project", "charter"],
        optional: true,
        prominent: true,
      },
      course: { type: "course", optional: true, prominent: true },
      // Optional instructor reimbursement: some clubs run volunteer outings without one.
      reimbursement: { type: "price", tag: "rimborso-uscita", optional: true, prominent: true },
      reimbursementOverride: {
        type: "money",
        override: true,
        optional: true,
        prominent: true,
        when: { path: "reimbursement" },
      },
      // Nobody on board is fine: a company's team building is billed apart.
      participants: {
        type: "list",
        min: 0,
        max: 50,
        uniqueBy: "party",
        optional: true,
        prominent: true,
        fields: {
          party,
          // Taken from a typed outing credit bucket (e.g. `nytec`, `clochard`, `vela`).
          creditBucket: { type: "text", optional: true },
          // Optional marina parking fee (members only, no VAT).
          parked: { type: "boolean", optional: true },
          paidCash: { type: "boolean", optional: true },
          overrideAmount: { ...override.overrideAmount },
          overrideReason: override.overrideReason,
        },
      },
      notes: optionalText,
    },
    post({ date, boat, instructor, course, reimbursement, reimbursementOverride, participants = [] }, book) {
      const outing = `${book.boat(boat).name} del ${date}`;
      for (const { party, creditBucket, parked, paidCash, overrideAmount } of participants) {
        const settlesForCash = [];
        if (creditBucket) {
          if (overrideAmount) throw new ValidationError("An included outing is already paid for");
        } else {
          settlesForCash.push(
            book.charge({
              party,
              price: book.price("uscita", { headcount: participants.length }),
              amountCents: overrideAmount,
              routing: "by_role",
              description: `Uscita in barca ${outing}`,
              boat,
              course,
            }),
          );
        }
        if (parked) {
          if (book.party(party).pricingRole === "non_member") {
            throw new ValidationError("Parking is reserved for members");
          }
          const parkingPrice = book.price("parcheggio", {});
          settlesForCash.push(
            book.charge({
              party,
              price: parkingPrice,
              routing: "institutional",
              description: `Parcheggio marina del ${date}`,
              boat,
              course,
            }),
          );
        }
        // No receipt: an outing has multiple payers, a receipt exactly one beneficiary.
        if (paidCash && settlesForCash.length > 0) {
          book.receive({ party, method: "cash", settles: settlesForCash });
        }
      }
      if (reimbursement) {
        book.accrue({
          party: instructor,
          price: book.price("rimborso-uscita", {}, reimbursement),
          amountCents: reimbursementOverride,
          description: `Rimborso uscita ${outing}`,
          boat,
          course,
        });
      }
    },
    effects: [
      {
        effect: "boat_log",
        boat: "boat",
        instructor: "instructor",
        activityType: "activityType",
        course: "course",
        participants: "participants",
        notes: "notes",
      },
    ],
    rules: [{ rule: "outings_left", participants: "participants" }],
  }),

  defineRecipe({
    recipeId: "boat_rental",
    version: 1,
    module: "activity:sailing",
    category: "member_ops",
    fields: {
      party,
      boat,
      date,
      ...override,
      depositCents: { type: "money", optional: true },
      depositMethod: { ...paymentMethod, when: { path: "depositCents" } },
    },
    post({ party, boat, date, overrideAmount, depositCents, depositMethod }, book) {
      book.charge({
        party,
        price: book.price("noleggio", { role: book.party(party).pricingRole }),
        amountCents: overrideAmount,
        routing: "by_role",
        description: `Noleggio barca ${book.boat(boat).name} del ${date}`,
        boat,
      });
      // A security deposit is held, not earned: it goes to 2050 and never onto a receipt.
      if (depositCents) {
        book.receive({ party, method: depositMethod, amountCents: depositCents, counter: "deposit", boat });
      }
    },
  }),

  // Version 2: optional course/project link for hostel, charter boat and insurance costs.
  defineRecipe({
    recipeId: "expense",
    version: 2,
    category: "treasury_ops",
    fields: {
      date,
      supplier: { ...supplier, requiredWhen: is("paidNow", false) },
      expenseAccountCode: { type: "account", accountType: "expense" },
      amountCents: money,
      fiscalNature: { type: "enum", options: ["institutional", "commercial"] },
      boat: { type: "boat", optional: true },
      course: { type: "course", optional: true, prominent: true },
      paidNow: { type: "boolean" },
      paymentMethod: { ...outgoingMethod, when: is("paidNow", true) },
      invoiceRef: optionalText,
      notes: text,
    },
    post({ supplier, expenseAccountCode, paidNow, paymentMethod, notes, ...input }, book) {
      const expense = {
        party: supplier,
        amountCents: input.amountCents,
        nature: input.fiscalNature,
        boat: input.boat,
        course: input.course,
        externalRef: input.invoiceRef,
      };
      if (paidNow) book.pay({ ...expense, method: paymentMethod, counterAccount: expenseAccountCode });
      else {
        book.accrue({
          ...expense,
          description: notes,
          expenseAccount: expenseAccountCode,
          payableAccount: ACCOUNT.payablesSuppliers,
        });
      }
    },
  }),

  // Team building, a school's sailing week, a sponsorship: a sale, whoever the customer is.
  // Version 2: optional course/project link and external invoice tracking (`TODO fattura`).
  defineRecipe({
    recipeId: "commercial_sale",
    version: 2,
    category: "treasury_ops",
    fields: {
      customer: { type: "party", tag: "customer" },
      date,
      description: text,
      totalCents: money,
      incomeAccountCode: { type: "account", accountType: "income", fiscalNature: "commercial" },
      vatRateBps,
      dueDate: { type: "date", optional: true },
      paidNow: { type: "boolean" },
      paymentMethod: { ...paymentMethod, when: is("paidNow", true) },
      boat: { type: "boat", optional: true },
      course: { type: "course", optional: true, prominent: true },
      invoiceRequired: { type: "boolean", optional: true, prominent: true },
      invoiceRef: optionalText,
    },
    post(
      {
        customer,
        description,
        totalCents,
        vatRateBps = "2200",
        dueDate,
        boat,
        course,
        invoiceRequired,
        invoiceRef,
        ...input
      },
      book,
    ) {
      const charge = book.charge({
        party: customer,
        amountCents: totalCents,
        incomeAccount: input.incomeAccountCode,
        vatRateBps: Number(vatRateBps),
        routing: "commercial",
        description,
        dueDate,
        boat,
        course,
        externalRef: invoiceRef,
        invoiceStatus: invoiceRef ? "issued" : invoiceRequired ? "pending" : "not_required",
        invoiceNumber: invoiceRef ?? null,
        invoicedAt: invoiceRef ? Date.parse(`${input.date}T00:00:00.000Z`) : null,
      });
      // No receipt: a commercial sale is invoiced, not receipted.
      if (input.paidNow) {
        book.receive({ party: customer, method: input.paymentMethod, settles: [charge], externalRef: invoiceRef });
      }
    },
  }),

  defineRecipe({
    recipeId: "instructor_payment",
    version: 1,
    category: "treasury_ops",
    fields: {
      instructor,
      date,
      apAllocations: {
        type: "allocations",
        party: "instructor",
        direction: "payable",
        controlAccount: ACCOUNT.payablesInstructors,
      },
      arNettingAllocations: { type: "allocations", party: "instructor", direction: "receivable", optional: true },
      // Netting may settle everything: with nothing left to pay out or collect, no method is needed.
      method: { ...outgoingMethod, optional: true, prominent: true },
    },
    post({ instructor, apAllocations, arNettingAllocations = [], method }, book) {
      // What the instructor owes is netted against what they are owed; then the rest is paid out, or
      // collected with a receipt, whichever side is left.
      const receivables = book.claims(arNettingAllocations);
      const payables = book.claims(apAllocations);
      const payableAccount = ACCOUNT.payablesInstructors;
      book.net({ party: instructor, receivables, payables, payableAccount });
      book.pay({ party: instructor, method, counterAccount: payableAccount, settles: payables });
      book.receive({ party: instructor, method, settles: receivables, receipt: true });
    },
    rules: [{ rule: "instructor_monthly_cap", party: "instructor" }],
  }),

  defineRecipe({
    recipeId: "supplier_payment",
    version: 1,
    category: "treasury_ops",
    fields: {
      supplier,
      date,
      apAllocations: {
        type: "allocations",
        party: "supplier",
        direction: "payable",
        controlAccount: ACCOUNT.payablesSuppliers,
      },
      method: outgoingMethod,
      externalRef: optionalText,
    },
    post({ supplier, apAllocations, method, externalRef }, book) {
      const settles = book.claims(apAllocations);
      book.pay({ party: supplier, method, counterAccount: ACCOUNT.payablesSuppliers, settles, externalRef });
    },
  }),

  // A student who dropped out before the partner school did anything, an invoice lower than expected.
  defineRecipe({
    recipeId: "supplier_reduction",
    version: 1,
    category: "treasury_ops",
    fields: {
      supplier,
      date,
      reductions: {
        type: "allocations",
        party: "supplier",
        direction: "payable",
        controlAccount: ACCOUNT.payablesSuppliers,
        startEmpty: true,
      },
      amountCents: { type: "money", optional: true, prominent: true },
      reason: text,
    },
    post({ supplier, reductions, amountCents }, book) {
      const settles = book.claims(reductions);
      book.reduce({ party: supplier, settles, amountCents, payableAccount: ACCOUNT.payablesSuppliers });
    },
  }),

  defineRecipe({
    recipeId: "cash_deposit",
    version: 1,
    category: "treasury_ops",
    fields: { date, amountCents: money, notes: optionalText },
    post({ amountCents }, book) {
      book.transfer({ from: ACCOUNT.cash, to: ACCOUNT.bank, amountCents });
    },
  }),

  // Version 2: optional course link, enrollment cancellation and outing credit revocations.
  defineRecipe({
    recipeId: "member_refund",
    version: 2,
    category: "treasury_ops",
    fields: {
      party,
      date,
      // A commercial sale carries VAT, which a credit note here would leave owed: void the sale instead.
      incomeAccountCode: { type: "account", accountType: "income", fiscalNature: "institutional" },
      amountCents: money,
      course: { type: "course", optional: true, prominent: true },
      enrollmentId: optionalText,
      cancelEnrollment: { type: "boolean", optional: true, when: { path: "enrollmentId" } },
      creditRevocations: {
        type: "list",
        min: 0,
        max: 20,
        optional: true,
        fields: {
          bucket: text,
          count: { type: "int", min: 1, max: 100 },
          course: { type: "course", optional: true },
          enrollmentId: optionalText,
        },
      },
      refundNow: { type: "boolean" },
      method: { ...outgoingMethod, when: is("refundNow", true) },
      reason: text,
    },
    post({ party, incomeAccountCode, amountCents, course, refundNow, method }, book) {
      const counterAccount = ACCOUNT.receivablesInstitutional;
      const credit = {
        from: counterAccount,
        to: incomeAccountCode,
        amountCents,
        kind: "credit_note",
        party,
        course,
      } as const;
      if (refundNow) {
        // The credit note creates the credit and the payment hands it back.
        book.transfer(credit);
        book.pay({ party, method, amountCents, counterAccount });
      } else {
        // The credit note lowers what the member still owes, oldest charge first, or stays as credit.
        book.transfer({ ...credit, settles: book.oldestFirst(party) });
      }
    },
    effects: [
      { effect: "cancel_enrollment", enrollmentId: "enrollmentId", party: "party", when: "cancelEnrollment" },
      { effect: "credit_revocations", party: "party", revocations: "creditRevocations" },
    ],
    rules: [{ rule: "grant_removal_bounds", party: "party", removals: "creditRevocations" }],
  }),

  // Removes unused outing credits (e.g. patente switch to motor-only) and converts used ones to a charge.
  defineRecipe({
    recipeId: "outing_grant_adjustment",
    version: 1,
    module: "activity:courses",
    category: "member_ops",
    allowNoPostings: true,
    fields: {
      party,
      date,
      course: { type: "course", optional: true, prominent: true },
      incomeAccountCode: {
        type: "account",
        accountType: "income",
        fiscalNature: "institutional",
        optional: true,
        prominent: true,
      },
      removals: {
        type: "list",
        min: 1,
        max: 10,
        fields: {
          bucket: text,
          enrollmentId: optionalText,
          revokeUnusedCount: { type: "int", min: 0, max: 100 },
          convertUsedCount: { type: "int", min: 0, max: 100 },
          unitValueCents: { type: "money", override: true, optional: true },
        },
      },
      reason: text,
    },
    post({ party, course, incomeAccountCode, removals, reason }, book) {
      let didSomething = false;
      for (const { bucket, revokeUnusedCount, convertUsedCount, unitValueCents } of removals) {
        if (revokeUnusedCount > 0) didSomething = true;
        if (convertUsedCount > 0) {
          if (!unitValueCents) {
            throw new ValidationError(`Converting used "${bucket}" outings requires a unit value`);
          }
          didSomething = true;
          book.charge({
            party,
            amountCents: convertUsedCount * unitValueCents,
            incomeAccount: incomeAccountCode ?? "4030",
            routing: "institutional",
            description: `Conversione ${convertUsedCount} uscite ${bucket} (${reason})`,
            course,
          });
        }
      }
      if (!didSomething) throw new ValidationError("There is nothing to adjust");
    },
    effects: [{ effect: "grant_removals", party: "party", course: "course", removals: "removals" }],
    rules: [{ rule: "grant_removal_bounds", party: "party", course: "course", removals: "removals" }],
  }),

  // Accrues the federation payable when a paid federation card is issued with its number.
  defineRecipe({
    recipeId: "issue_federation_card",
    version: 1,
    module: "jurisdiction:it-asd",
    category: "member_ops",
    fields: {
      party,
      federation: { type: "party", tag: "federation" },
      date,
      membershipId: text,
      issuancePrice: { type: "price", tag: "emissione-tessera" },
      externalCardNumber: text,
    },
    post({ party, federation, issuancePrice, externalCardNumber }, book) {
      const fed = book.party(federation).party;
      const price = book.price("emissione-tessera", fed.code ? { federation: fed.code } : {}, issuancePrice);
      book.accrue({
        party: federation,
        price,
        description: `${price.name} n. ${externalCardNumber} – ${book.party(party).party.displayName}`,
      });
    },
    effects: [{ effect: "issue_card", membershipId: "membershipId", externalCardNumber: "externalCardNumber" }],
    rules: [{ rule: "card_issuable", party: "party", membershipId: "membershipId", federation: "federation" }],
  }),

  defineRecipe({
    recipeId: "card_payout",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      provider: { type: "enum", options: ["pos_card", "satispay", "stripe"] },
      grossCents: money,
      batchFeeCents: { type: "money", optional: true },
    },
    post({ grossCents, batchFeeCents }, book) {
      book.transfer({ from: ACCOUNT.pos, to: ACCOUNT.bank, amountCents: grossCents, feeCents: batchFeeCents });
    },
  }),

  defineRecipe({
    recipeId: "deposit_release",
    version: 1,
    module: "activity:sailing",
    category: "treasury_ops",
    fields: {
      party,
      boat,
      date,
      returnCents: { type: "money", allowZero: true },
      forfeitCents: { type: "money", allowZero: true },
      method: { ...outgoingMethod, when: { path: "returnCents" } },
      reason: optionalText,
    },
    post({ party, boat, returnCents, forfeitCents, method }, book) {
      const deposits = ACCOUNT.deposits;
      if (returnCents) book.pay({ party, method, amountCents: returnCents, counterAccount: deposits, boat });
      // Keeping (part of) a deposit turns it into income.
      if (forfeitCents) {
        book.transfer({ from: ACCOUNT.otherIncome, to: deposits, amountCents: forfeitCents, party, boat });
      }
    },
    rules: [{ rule: "held_deposit", party: "party", boat: "boat", amounts: ["returnCents", "forfeitCents"] }],
  }),

  defineRecipe({
    recipeId: "federation_remittance",
    version: 1,
    module: "jurisdiction:it-asd",
    category: "treasury_ops",
    fields: { federation: { type: "party", tag: "federation" }, date, amountCents: money, notes: text },
    post({ federation, amountCents }, book) {
      const counterAccount = ACCOUNT.payablesFederations;
      book.pay({ party: federation, method: "bank_transfer", amountCents, counterAccount });
    },
  }),

  defineRecipe({
    recipeId: "write_off",
    version: 1,
    category: "treasury_ops",
    fields: { party, date, openItems: { type: "open_items", party: "party" }, boardResolutionRef: text },
    post({ party, openItems }, book) {
      const settles = book.whole(openItems);
      book.transfer({
        from: ACCOUNT.receivablesInstitutional,
        to: ACCOUNT.badDebts,
        kind: "write_off",
        party,
        settles,
      });
    },
  }),

  // Who owed what on the last day before the club's books here begin. It comes from an import, and is
  // one operation: approved as a whole, cancelled as a whole.
  defineRecipe({
    recipeId: "opening_balances",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      lines: {
        type: "list",
        min: 1,
        // Each may name another person, and D1 takes 100 parameters a query.
        max: 90,
        fields: {
          party,
          balance: { type: "enum", options: ["owes_us", "we_owe", "paid_ahead"] },
          amountCents: money,
          accountCode: { type: "account", optional: true, prominent: true },
          vatRateBps,
          description: text,
        },
      },
    },
    post({ lines }, book) {
      for (const { accountCode, vatRateBps, ...line } of lines) {
        book.opening({ ...line, account: accountCode, vatRateBps: vatRateBps && Number(vatRateBps) });
      }
    },
    rules: [{ rule: "opened_once", lines: "lines" }],
  }),

  defineRecipe({
    recipeId: "manual_entry",
    version: 1,
    category: "treasury_ops",
    fields: {
      date,
      narration: text,
      lines: {
        type: "list",
        min: 2,
        max: 30,
        fields: {
          accountCode: { type: "account" },
          side: { type: "enum", options: ["debit", "credit"] },
          amountCents: money,
          fiscalNature: { type: "enum", options: ["institutional", "commercial", "none"], optional: true },
          party: { type: "party", optional: true },
          boat: { type: "boat", optional: true },
          course: { type: "course", optional: true },
          externalRef: optionalText,
        },
      },
    },
    post({ lines }, book) {
      for (const { accountCode, fiscalNature, ...line } of lines) {
        book.line({ ...line, account: accountCode, nature: fiscalNature });
      }
    },
  }),
];

export const findRecipe = (recipeId: string) => RECIPES.find((recipe) => recipe.recipeId === recipeId);
