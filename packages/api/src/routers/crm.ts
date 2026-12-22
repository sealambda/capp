import { consentPurposeInput, segmentInput, segmentPreviewInput, XLSX_MIME } from "@capp/core";
import { z } from "zod";
import { orgInput, orgProcedure } from "../procedures.ts";
import { download, downloadOutput } from "./download.ts";
import { createServices } from "./services.ts";

const tags = ["CRM"];
const base = "/orgs/{orgSlug}/crm";
const id = z.string().min(1).max(64);

const crm = orgProcedure.use(({ context, next }) => next({ context: { crm: createServices(context).crm } }));

export const crmRouter = {
  listConsentPurposes: crm
    .route({ method: "GET", path: `${base}/consent-purposes`, tags })
    .input(orgInput.extend({ activeOnly: z.boolean().default(false) }))
    .handler(({ context, input }) => context.crm.listConsentPurposes(input.activeOnly)),

  saveConsentPurpose: crm
    .route({ method: "POST", path: `${base}/consent-purposes`, tags })
    .input(orgInput.extend(consentPurposeInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.crm.saveConsentPurpose(payload)),

  listSegments: crm
    .route({ method: "GET", path: `${base}/segments`, tags })
    .input(orgInput)
    .handler(({ context }) => context.crm.listSegments()),

  getSegment: crm
    .route({ method: "GET", path: `${base}/segments/{id}`, tags })
    .input(orgInput.extend({ id }))
    .handler(({ context, input }) => context.crm.getSegment(input.id)),

  saveSegment: crm
    .route({ method: "POST", path: `${base}/segments`, tags })
    .input(orgInput.extend(segmentInput.shape))
    .handler(({ context, input: { orgSlug: _, ...payload } }) => context.crm.saveSegment(payload)),

  deleteSegment: crm
    .route({ method: "DELETE", path: `${base}/segments/{id}`, tags })
    .input(orgInput.extend({ id }))
    .output(z.void())
    .handler(({ context, input }) => context.crm.deleteSegment(input.id)),

  previewSegment: crm
    .route({ method: "POST", path: `${base}/segments/preview`, tags })
    .input(orgInput.extend(segmentPreviewInput.shape))
    .handler(({ context, input: { orgSlug: _, ...spec } }) => context.crm.previewSegment(spec)),

  exportAudienceCsv: crm
    .route({ method: "POST", path: `${base}/segments/export/csv`, tags, outputStructure: "detailed" })
    .input(orgInput.extend(segmentPreviewInput.shape))
    .output(downloadOutput)
    .handler(async ({ context, input: { orgSlug, ...spec } }) => {
      const csv = await context.crm.exportAudienceCsv(spec);
      return download(new File([csv], `${orgSlug}-audience.csv`, { type: "text/csv;charset=utf-8" }));
    }),

  exportAudienceXlsx: crm
    .route({ method: "POST", path: `${base}/segments/export/xlsx`, tags, outputStructure: "detailed" })
    .input(orgInput.extend(segmentPreviewInput.shape))
    .output(downloadOutput)
    .handler(async ({ context, input: { orgSlug, ...spec } }) => {
      const bytes = await context.crm.exportAudienceXlsx(spec);
      return download(new File([bytes], `${orgSlug}-audience.xlsx`, { type: XLSX_MIME }));
    }),
};
