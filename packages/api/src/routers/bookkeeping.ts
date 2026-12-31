import { checkPriceInput, courseVariantSchema, type Field, priceInput, pricePatch, ValidationError } from "@capp/core";
import { summarizeOperation } from "@capp/i18n/bookkeeping";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { booksRouter, exportsRouter } from "./books.ts";
import { createServices } from "./services.ts";

const tags = ["Bookkeeping"];
const base = "/orgs/{orgSlug}/bookkeeping";

const id = z.string().min(1).max(64);
/** Sent with everything that adds to the books, so a retry on a weak connection cannot record it twice. */
const idempotencyKey = z.string().min(8).max(128);
const day = z.iso.date();
// `coerce`: over REST these arrive as path or query strings.
const year = z.coerce.number().int().min(2000).max(2100);
const cents = z.number().int();
const allocation = z.object({ openItemId: id, amountCents: cents.positive() });
const operationRef = orgInput.extend({ id });

const operationOutput = z.object({
  id: z.string(),
  recipeId: z.string(),
  recipeVersion: z.number(),
  status: z.enum(["draft", "posted", "voided"]),
  occurredOn: z.string(),
  channel: z.enum(["ui", "cli", "mcp_agent", "api"]),
  createdByUserId: z.string(),
  createdAt: z.number(),
  postedAt: z.number().nullable(),
  voidedAt: z.number().nullable(),
  voidReason: z.string().nullable(),
  /** What was submitted, so a draft can be reopened in its form. */
  input: z.record(z.string(), z.unknown()),
  /** Language-neutral facts; `@capp/i18n/bookkeeping` turns them into a sentence in any locale. */
  summary: z.object({
    recipeId: z.string(),
    values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  }),
  /** The one-sentence confirmation in Italian, ready to be shown or spoken. */
  summaryIt: z.string(),
  receiptId: z.string().nullable(),
});
const submittedOutput = z.object({ operation: operationOutput, warnings: z.array(z.string()) });

type Operation = Omit<z.infer<typeof operationOutput>, "summaryIt">;
const withSummary = <T extends Operation>(operation: T) => ({
  ...operation,
  summaryIt: summarizeOperation(operation.summary, { locale: "it" }),
});
const submitted = <T extends Operation>({ operation, warnings }: { operation: T; warnings: string[] }) => ({
  operation: withSummary(operation),
  warnings,
});

const openItem = z.object({
  id: z.string(),
  itemDate: z.string(),
  description: z.string(),
  originalAmountCents: cents,
  openCents: cents,
});
const party = z.object({ id: z.string(), displayName: z.string() });
const statementItem = openItem.extend({ controlAccountCode: z.string(), dueDate: z.string().nullable() });
const reportRow = z.object({
  kind: z.enum(["account", "advances", "refunds", "deposits", "payables"]),
  accountCode: z.string(),
  accountName: z.string(),
  group: z.string(),
  institutionalCents: cents,
  commercialCents: cents,
  otherCents: cents,
  totalCents: cents,
});
const vatPeriod = z.object({
  label: z.string(),
  imponibileCents: cents,
  ivaIncassataCents: cents,
  ivaDovutaForfaitCents: cents,
});
const activity = z.object({
  id: z.string(),
  name: z.string(),
  incomeCents: cents,
  expenseCents: cents,
  netCents: cents,
});
const nameAndTaxCode = z.object({ name: z.string(), taxCode: z.string().nullable() });
const named = z.object({ code: z.string(), name: z.string() });
const pickedParty = z.object({
  id: z.string(),
  kind: z.enum(["person", "organization"]),
  displayName: z.string(),
  birthYear: z.number().nullable(),
  tags: z.array(z.string()),
});
const priceOutput = z.object({
  code: z.string(),
  name: z.string(),
  grossAmountCents: cents,
  validFrom: z.string(),
  retiredOn: z.string().nullable(),
  tags: z.array(z.string()),
  conditions: z.record(z.string(), z.string()),
  /** Who gets a part of it. What a supplier gets is shown to officers and auditors only. */
  shares: z.array(z.object({ partyId: z.string(), name: z.string(), amountCents: cents })),
});

const bookkeeping = orgProcedure.use(({ context, next }) =>
  next({ context: { bookkeeping: createServices(context).bookkeeping } }),
);

export const bookkeepingRouter = {
  /** What the caller can record, and how each form is built. */
  listRecipes: bookkeeping
    .route({ method: "GET", path: `${base}/recipes`, tags })
    .input(orgInput)
    .output(
      z.object({
        recipes: z.array(
          z.object({
            recipeId: z.string(),
            version: z.number(),
            category: z.enum(["outing", "member_ops", "treasury_ops"]),
            fields: z.custom<Record<string, Field>>(),
            access: z.enum(["post", "draft", "none"]),
          }),
        ),
        pinnedRecipes: z.array(z.string()).nullable(),
        cashBoxCents: cents.nullable(),
      }),
    )
    .handler(({ context }) => context.bookkeeping.listRecipes()),

  /** Updates this user's pinned booking operations (`null` resets to defaults). */
  updatePinnedRecipes: bookkeeping
    .route({ method: "PUT", path: `${base}/preferences/pinned`, tags })
    .input(orgInput.extend({ recipeIds: z.array(z.string().min(1).max(64)).max(30).nullable() }))
    .output(z.object({ pinnedRecipes: z.array(z.string()).nullable() }))
    .handler(({ context, input }) => context.bookkeeping.updatePinnedRecipes(input.recipeIds)),

  /** The short lists the forms pick from: boats and courses in use, categories, federations. */
  getPickers: bookkeeping
    .route({ method: "GET", path: `${base}/pickers`, tags })
    .input(orgInput)
    .output(
      z.object({
        boats: z.array(named.extend({ id: z.string() })),
        courses: z.array(
          named.extend({
            id: z.string(),
            kind: z.enum(["course", "project"]),
            beneficiaryPartyId: z.string().nullable(),
            startDate: z.string().nullable(),
            defaultPriceCode: z.string().nullable(),
            defaultPriceCents: cents.nullable(),
            defaultAccountCode: z.string().nullable(),
            variants: z.array(courseVariantSchema),
            outingGrants: z.array(
              z.object({
                bucket: z.string(),
                count: z.number().int(),
                faceValueCents: z.number().int().nullable(),
              }),
            ),
          }),
        ),
        cardTypes: z.array(named.extend({ active: z.boolean() })),
        defaultSeasonYear: z.number().int(),
        expenseAccounts: z.array(named.extend({ fiscalNature: z.string() })),
        incomeAccounts: z.array(named.extend({ fiscalNature: z.string() })),
        payableAccounts: z.array(named),
        allAccounts: z.array(named.extend({ type: z.string(), fiscalNature: z.string() })),
        federations: z.array(pickedParty.extend({ code: z.string().nullable() })),
        /** The caller's own party, when their login is linked to one. */
        self: pickedParty.nullable(),
      }),
    )
    .handler(({ context }) => context.bookkeeping.getPickers()),

  /** Posts the operation, or saves it as a draft when the caller (or an agent) may not post it. */
  submitOperation: bookkeeping
    .route({ method: "POST", path: `${base}/operations`, successStatus: 201, tags })
    .input(
      orgInput.extend({
        recipeId: z.string().min(1).max(64),
        input: z.record(z.string(), z.unknown()),
        idempotencyKey,
      }),
    )
    .output(submittedOutput)
    .handler(async ({ context, input }) => submitted(await context.bookkeeping.submit(input))),
  /** What `submitOperation` would record for this input, without recording it: a form shows it before the tap. */
  previewOperation: bookkeeping
    .route({ method: "POST", path: `${base}/operations/preview`, tags })
    .input(orgInput.extend({ recipeId: z.string().min(1).max(64), input: z.record(z.string(), z.unknown()) }))
    .output(z.object({ summary: operationOutput.shape.summary, summaryIt: z.string(), warnings: z.array(z.string()) }))
    .handler(async ({ context, input }) => {
      const { summary, warnings } = await context.bookkeeping.preview(input);
      return { summary, summaryIt: summarizeOperation(summary, { locale: "it" }), warnings };
    }),
  approveDraft: bookkeeping
    .route({ method: "POST", path: `${base}/operations/{id}/approve`, tags })
    .input(operationRef)
    .output(submittedOutput)
    .handler(async ({ context, input }) => submitted(await context.bookkeeping.approveDraft(input.id))),
  discardDraft: bookkeeping
    .route({ method: "DELETE", path: `${base}/operations/{id}`, tags })
    .input(operationRef)
    .handler(({ context, input }) => context.bookkeeping.discardDraft(input.id)),
  voidOperation: bookkeeping
    .route({ method: "POST", path: `${base}/operations/{id}/void`, tags })
    .input(operationRef.extend({ reason: z.string().trim().min(1).max(500) }))
    .output(operationOutput)
    .handler(async ({ context, input }) =>
      withSummary(await context.bookkeeping.voidOperation(input.id, input.reason)),
    ),
  /** Puts credit a member already has onto open charges: no money moves. */
  applyCredit: bookkeeping
    .route({ method: "POST", path: `${base}/credits/apply`, tags })
    .input(
      orgInput.extend({
        partyId: id,
        allocations: z.array(allocation).min(1).max(50),
        date: day.optional(),
        idempotencyKey,
      }),
    )
    .output(z.object({ appliedCents: cents }))
    .handler(({ context, input }) => context.bookkeeping.applyCredit(input)),

  /** The dashboard's health strip: cash and bank as of today, and what the directory lists as owed. */
  overview: bookkeeping
    .route({ method: "GET", path: `${base}/overview`, tags })
    .input(orgInput)
    .output(z.object({ cashCents: cents, bankCents: cents, receivablesCents: cents, payablesCents: cents }))
    .handler(({ context }) => context.bookkeeping.overview()),

  listOperations: bookkeeping
    .route({ method: "GET", path: `${base}/operations`, tags })
    .input(
      orgInput.extend({
        status: z.enum(["draft", "posted", "voided"]).optional(),
        recipeId: z.string().max(64).optional(),
        dateFrom: day.optional(),
        dateTo: day.optional(),
        partyId: id.optional(),
        cursor: z.string().max(128).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
    )
    .output(z.array(operationOutput))
    .handler(async ({ context, input: { orgSlug: _, cursor, ...filter } }) => {
      let before: { occurredOn: string; id: string } | undefined;
      if (cursor) {
        const [occurredOn, opId] = cursor.split("~");
        if (!occurredOn || !opId) throw new ValidationError("Invalid cursor");
        before = { occurredOn, id: opId };
      }
      return (await context.bookkeeping.listOperations({ ...filter, before })).map(withSummary);
    }),
  getOperation: bookkeeping
    .route({ method: "GET", path: `${base}/operations/{id}`, tags })
    .input(operationRef)
    .output(operationOutput)
    .handler(async ({ context, input }) => withSummary(await context.bookkeeping.getOperation(input.id))),
  /** What a party still owes or is owed, item by item. */
  openItems: bookkeeping
    .route({ method: "GET", path: `${base}/open-items`, tags })
    .input(orgInput.extend({ partyId: id, direction: z.enum(["receivable", "payable"]).optional() }))
    .output(
      z.array(
        openItem.extend({
          direction: z.enum(["receivable", "payable"]),
          controlAccountCode: z.string(),
          invoiceStatus: z.enum(["not_required", "pending", "issued"]),
          invoiceNumber: z.string().nullable(),
          invoicedAt: z.number().nullable(),
        }),
      ),
    )
    .handler(({ context, input }) => context.bookkeeping.listOpenItems(input)),

  /** Receivable open items waiting for an externally issued invoice number (`TODO fattura`). */
  pendingInvoices: bookkeeping
    .route({ method: "GET", path: `${base}/invoices/pending`, tags })
    .input(orgInput)
    .output(
      z.array(
        openItem.extend({
          partyId: z.string(),
          partyName: z.string(),
          dueDate: z.string().nullable(),
          controlAccountCode: z.string(),
          sourceOperationId: z.string(),
          invoiceStatus: z.enum(["not_required", "pending", "issued"]),
          invoiceNumber: z.string().nullable(),
          invoicedAt: z.number().nullable(),
        }),
      ),
    )
    .handler(({ context }) => context.bookkeeping.listPendingInvoices()),

  /** Records an external invoice number on a receivable open item without modifying posted journal entries. */
  recordInvoiceNumber: bookkeeping
    .route({ method: "POST", path: `${base}/open-items/{openItemId}/invoice`, tags })
    .input(
      orgInput.extend({
        openItemId: id,
        invoiceNumber: z.string().trim().min(1).max(80),
        invoicedAt: z.number().int().optional(),
      }),
    )
    .output(
      z.object({
        openItemId: z.string(),
        invoiceNumber: z.string(),
        invoicedAt: z.number(),
        invoiceStatus: z.literal("issued"),
      }),
    )
    .handler(({ context, input }) =>
      context.bookkeeping.recordInvoiceNumber({
        openItemId: input.openItemId,
        invoiceNumber: input.invoiceNumber,
        invoicedAt: input.invoicedAt,
      }),
    ),

  /** Everything between the organization and one party: what it owes, is owed, and the deposits held for it. */
  partyStatement: bookkeeping
    .route({ method: "GET", path: `${base}/statements/party/{partyId}`, tags })
    .input(
      orgInput.extend({
        partyId: id,
        /** The month of the instructor cap meter; this one when omitted. */
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional(),
      }),
    )
    .output(
      z.object({
        party: party.extend({ kind: z.enum(["person", "organization"]), tags: z.array(z.string()) }),
        summary: z.object({
          receivableDueCents: cents,
          receivableInstitutionalCents: cents,
          receivableCommercialCents: cents,
          payableDueCents: cents,
          payableByAccount: z.record(z.string(), cents),
          depositsHeldCents: cents,
          netPositionCents: cents,
          nettableInstructorCents: cents,
        }),
        receivables: z.object({ openItems: z.array(statementItem), unallocatedCreditCents: cents }),
        payables: z.object({ openItems: z.array(statementItem) }),
        deposits: z.array(
          z.object({ boatId: z.string().nullable(), boatName: z.string().nullable(), heldCents: cents }),
        ),
        instructor: z
          .object({
            groups: z.array(
              z.object({
                month: z.string(),
                boatId: z.string().nullable(),
                boatName: z.string().nullable(),
                openCents: cents,
                count: z.number(),
              }),
            ),
            openTotalCents: cents,
            month: z.string(),
            monthSettledGrossCents: cents,
            ytdSettledGrossCents: cents,
            monthlyCapCents: cents.nullable(),
            capExceeded: z.boolean(),
          })
          .nullable(),
      }),
    )
    .handler(({ context, input }) => context.bookkeeping.partyStatement(input.partyId, input.month)),
  /** Everything a printed receipt must show (DM 28/03/2007). */
  getReceipt: bookkeeping
    .route({ method: "GET", path: `${base}/receipts/{receiptId}`, tags })
    .input(orgInput.extend({ receiptId: id }))
    .output(
      z.object({
        id: z.string(),
        operationId: z.string(),
        number: z.string(),
        issueDate: z.string(),
        status: z.enum(["issued", "voided"]),
        voidReason: z.string().nullable(),
        issuer: z.object({
          legalName: z.string(),
          legalAddress: z.string().nullable(),
          taxCode: z.string().nullable(),
          vatNumber: z.string().nullable(),
        }),
        beneficiary: nameAndTaxCode,
        payer: nameAndTaxCode.nullable(),
        sport: z.string(),
        lines: z.array(z.object({ description: z.string(), amountCents: cents })),
        totalCents: cents,
        isTraceable: z.boolean(),
        paymentLine: z.string(),
        legalNotes: z.array(z.string()),
      }),
    )
    .handler(({ context, input }) => context.bookkeeping.getReceipt(input.receiptId)),

  /** What came in and went out, by cash. By accrual the same year is `books.incomeStatement`. */
  rendiconto: bookkeeping
    .route({ method: "GET", path: `${base}/reports/rendiconto`, tags })
    .input(orgInput.extend({ year }))
    .output(
      z.object({
        year: z.number(),
        from: z.string(),
        to: z.string(),
        inflows: z.array(reportRow),
        outflows: z.array(reportRow),
        totalInflowsCents: cents,
        totalOutflowsCents: cents,
        netCents: cents,
        /** The report must equal the change in cash, bank and card balances. */
        tieOut: z.object({ openingLiquidCents: cents, closingLiquidCents: cents, ok: z.boolean() }),
      }),
    )
    .handler(({ context, input }) => context.bookkeeping.rendiconto(input.year)),
  registroIvaMinori: bookkeeping
    .route({ method: "GET", path: `${base}/reports/iva-minori`, tags })
    .input(orgInput.extend({ year }))
    .output(
      z.object({
        year: z.number(),
        months: z.array(vatPeriod),
        quarters: z.array(vatPeriod),
        ytdCommercialTotalCents: cents,
        ceilingCents: cents.nullable(),
        ceilingExceeded: z.boolean(),
        iresForfaitBaseCents: cents,
      }),
    )
    .handler(({ context, input }) => context.bookkeeping.registroIvaMinori(input.year)),
  /** Income, expenses and result per boat and per course. */
  activityExtract: bookkeeping
    .route({ method: "GET", path: `${base}/reports/activities`, tags })
    .input(orgInput.extend({ year }))
    .output(z.object({ year: z.number(), boats: z.array(activity), courses: z.array(activity) }))
    .handler(({ context, input }) => context.bookkeeping.activityExtract(input.year)),
  /** Locks a fiscal year against new entries and against voids of its operations. */
  closePeriod: bookkeeping
    .route({ method: "POST", path: `${base}/periods/{year}/close`, tags })
    .input(orgInput.extend({ year }))
    .output(z.object({ fiscalYear: z.number(), startsOn: z.string(), endsOn: z.string(), status: z.literal("closed") }))
    .handler(({ context, input }) => context.bookkeeping.closePeriod(input.year)),
  /** Every price, retired ones included. */
  listPrices: bookkeeping
    .route({ method: "GET", path: `${base}/prices`, tags })
    .input(orgInput)
    .output(z.array(priceOutput))
    .handler(({ context }) => context.bookkeeping.listPrices()),
  /** Adds a price (from scratch via `kind`, or cloned from `from`; with `replace`, retires `from`). */
  createPrice: bookkeeping
    .route({ method: "POST", path: `${base}/prices`, successStatus: 201, tags })
    .input(orgInput.extend(priceInput.shape).superRefine(checkPriceInput))
    .output(priceOutput)
    .handler(({ context, input: { orgSlug: _, ...price } }) => context.bookkeeping.createPrice(price)),
  /** Edits a price's name, amount, shares, dates, tags or conditions. */
  updatePrice: bookkeeping
    .route({ method: "PATCH", path: `${base}/prices/{code}`, tags })
    .input(orgInput.extend({ code: id, ...pricePatch.shape }))
    .output(priceOutput)
    .handler(({ context, input: { orgSlug: _, code, ...patch } }) => context.bookkeeping.updatePrice(code, patch)),
  /** Deletes a price. Past operations keep their own price snapshot. */
  deletePrice: bookkeeping
    .route({ method: "DELETE", path: `${base}/prices/{code}`, tags })
    .input(orgInput.extend({ code: id }))
    .output(z.void())
    .handler(({ context, input }) => context.bookkeeping.deletePrice(input.code)),
  books: booksRouter,
  exports: exportsRouter,
};
