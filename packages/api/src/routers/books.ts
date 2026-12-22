import { AGING_BUCKETS, booksFilter, WORKBOOK_SHEETS, XLSX_MIME } from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { download, downloadOutput } from "./download.ts";
import { createServices } from "./services.ts";

// The accountant's workbench (`/bookkeeping/books/*`) and the downloads: owner and auditor only.

const tags = ["Books"];
const base = "/orgs/{orgSlug}/bookkeeping/books";
const cents = z.number().int();
const accountRef = { code: z.string(), name: z.string(), type: z.string(), parentCode: z.string().nullable() };
const period = { year: z.number(), from: z.string(), to: z.string() };
const summary = z.object({
  recipeId: z.string(),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
const amounts = {
  institutionalCents: cents,
  commercialCents: cents,
  totalCents: cents,
  monthly: z.array(cents),
};
const statementSection = z.object({
  lines: z.array(z.object({ ...accountRef, ...amounts })),
  total: z.object(amounts),
});
const sheetSide = z.object({
  lines: z.array(z.object({ ...accountRef, balanceCents: cents })),
  totalCents: cents,
});
const filtered = orgInput.extend(booksFilter.shape);

const books = orgProcedure.use(({ context, next }) => next({ context: { books: createServices(context).books } }));

export const booksRouter = {
  trialBalance: books
    .route({ method: "GET", path: `${base}/trial-balance`, tags })
    .input(filtered)
    .output(
      z.object({
        ...period,
        lines: z.array(
          z.object({ ...accountRef, openingCents: cents, debitCents: cents, creditCents: cents, closingCents: cents }),
        ),
        priorYearsCents: cents,
        totals: z.object({ openingCents: cents, debitCents: cents, creditCents: cents, closingCents: cents }),
        balanced: z.boolean(),
      }),
    )
    .handler(({ context, input }) => context.books.trialBalance(input)),
  incomeStatement: books
    .route({ method: "GET", path: `${base}/income-statement`, tags })
    .input(filtered)
    .output(
      z.object({
        ...period,
        months: z.array(z.string()),
        income: statementSection,
        expense: statementSection,
        result: z.object(amounts),
      }),
    )
    .handler(({ context, input }) => context.books.incomeStatement(input)),
  /** As of the period's last day. */
  balanceSheet: books
    .route({ method: "GET", path: `${base}/balance-sheet`, tags })
    .input(filtered)
    .output(
      z.object({
        year: z.number(),
        asOf: z.string(),
        assets: sheetSide,
        liabilities: sheetSide,
        equity: sheetSide,
        priorYearsResultCents: cents,
        currentResultCents: cents,
        totalLiabilitiesAndEquityCents: cents,
        isBalanced: z.boolean(),
      }),
    )
    .handler(({ context, input }) => context.books.balanceSheet(input)),
  journal: books
    .route({ method: "GET", path: `${base}/journal`, tags })
    .input(
      filtered.extend({
        q: z.string().trim().max(120).optional(),
        cursor: z.string().max(120).optional(),
        limit: z.coerce.number().int().min(1).max(90).optional(),
      }),
    )
    .output(
      z.object({
        from: z.string(),
        to: z.string(),
        entries: z.array(
          z.object({
            id: z.string(),
            entryDate: z.string(),
            number: z.string(),
            operationId: z.string(),
            isReversal: z.boolean(),
            summary,
            postings: z.array(
              z.object({
                id: z.string(),
                accountCode: z.string(),
                accountName: z.string(),
                amountCents: cents,
                fiscalNature: z.string(),
                partyName: z.string().nullable(),
                boatName: z.string().nullable(),
                courseName: z.string().nullable(),
                externalRef: z.string().nullable(),
              }),
            ),
          }),
        ),
        nextCursor: z.string().nullable(),
      }),
    )
    .handler(({ context, input }) => context.books.journal(input)),
  accountRegister: books
    .route({ method: "GET", path: `${base}/accounts/{code}`, tags })
    .input(filtered.extend({ code: z.string().min(1).max(20) }))
    .output(
      z.object({
        from: z.string(),
        to: z.string(),
        account: z.object({ code: z.string(), name: z.string(), type: z.string(), isLiquid: z.boolean() }),
        openingCents: cents,
        closingCents: cents,
        lines: z.array(
          z.object({
            id: z.string(),
            entryDate: z.string(),
            number: z.string(),
            operationId: z.string(),
            summary,
            amountCents: cents,
            debitCents: cents,
            creditCents: cents,
            balanceCents: cents,
            partyId: z.string().nullable(),
            partyName: z.string().nullable(),
            externalRef: z.string().nullable(),
            reconciledAt: z.number().nullable(),
          }),
        ),
        sparkline: z.array(z.object({ date: z.string(), balanceCents: cents })),
      }),
    )
    .handler(({ context, input: { code, ...filter } }) => context.books.accountRegister(code, filter)),
  /** Ticks (or clears) postings of a cash or bank account as matching the bank statement. */
  reconcile: books
    .route({ method: "POST", path: `${base}/reconcile`, tags })
    .input(
      orgInput.extend({
        accountCode: z.string().min(1).max(20),
        postingIds: z.array(z.string().min(1).max(64)).min(1).max(500),
        reconciled: z.boolean(),
      }),
    )
    .output(z.object({ accountCode: z.string(), count: z.number(), reconciled: z.boolean() }))
    .handler(({ context, input }) => context.books.reconcile(input)),
  /** What was open at the end of `asOf` (today by default), by age; deposits held beside it. */
  openItems: books
    .route({ method: "GET", path: `${base}/open-items`, tags })
    .input(orgInput.extend({ asOf: z.iso.date().optional() }))
    .output(
      z.object({
        asOf: z.string(),
        items: z.array(
          z.object({
            id: z.string(),
            direction: z.enum(["receivable", "payable"]),
            partyId: z.string(),
            partyName: z.string(),
            controlAccountCode: z.string(),
            itemDate: z.string(),
            dueDate: z.string().nullable(),
            description: z.string(),
            originalAmountCents: cents,
            openCents: cents,
            daysPastDue: z.number(),
            bucket: z.enum(AGING_BUCKETS),
          }),
        ),
        receivable: z.record(z.enum(AGING_BUCKETS), cents),
        payable: z.record(z.enum(AGING_BUCKETS), cents),
        deposits: z.array(z.object({ partyId: z.string(), partyName: z.string(), heldCents: cents })),
      }),
    )
    .handler(({ context, input }) => context.books.openItems(input.asOf)),
};

export const exportsRouter = {
  /** The accountant's workbook for a fiscal year (.xlsx), or one of its sheets. */
  xlsx: books
    .route({ method: "GET", path: "/orgs/{orgSlug}/bookkeeping/exports/xlsx", tags, outputStructure: "detailed" })
    .input(
      orgInput.extend({ year: z.coerce.number().int().min(2000).max(2100), sheet: z.enum(WORKBOOK_SHEETS).optional() }),
    )
    .output(downloadOutput)
    .handler(async ({ context, input }) => {
      const bytes = await context.books.exportWorkbook(input);
      const name = `${input.orgSlug}-${input.sheet?.toLowerCase().replace(/_/g, "-") ?? "contabilita"}-${input.year}.xlsx`;
      return download(new File([bytes], name, { type: XLSX_MIME }));
    }),
  /** The fiscal year as a Beancount ledger. */
  beancount: books
    .route({ method: "GET", path: "/orgs/{orgSlug}/bookkeeping/exports/beancount", tags, outputStructure: "detailed" })
    .input(orgInput.extend({ year: z.coerce.number().int().min(2000).max(2100) }))
    .output(downloadOutput)
    .handler(async ({ context, input }) => {
      const text = await context.books.exportBeancount(input.year);
      return download(
        new File([text], `${input.orgSlug}-${input.year}.beancount`, { type: "text/plain; charset=utf-8" }),
      );
    }),
};
