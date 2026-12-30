import { createStaffAccess } from "@capp/auth";
import {
  type Actor,
  createApiKeyService,
  createBookkeepingService,
  createBooksService,
  createCoursesService,
  createCrmService,
  createDirectoryService,
  createFleetService,
  createImportService,
  createMembershipRequestsService,
  createMembershipService,
  createPortalService,
  parseOrgProfile,
} from "@capp/core";
import { findUserLocale, newId, type TenantDb } from "@capp/db";
import { getLocale, isSupportedLocale } from "@capp/i18n";
import { summarizeOperation } from "@capp/i18n/bookkeeping";
import {
  alreadyMemberNoticeEmail,
  medicalCertReviewedEmail,
  requestApprovedEmail,
  requestReceivedEmail,
  requestRejectedEmail,
} from "@capp/i18n/emails";
import type { AppContext } from "../context.ts";

/** The recipient's own language when it is known and supported, else `fallback`: the caller's. */
const localeOr = (own: string | undefined, fallback: ReturnType<typeof getLocale>) =>
  isSupportedLocale(own) ? own : fallback;

export const buildRequestEmails = (locale = getLocale()) => ({
  alreadyMemberNotice: (input: Parameters<typeof alreadyMemberNoticeEmail>[0]) =>
    alreadyMemberNoticeEmail(input, { locale }),
  requestReceived: (input: Parameters<typeof requestReceivedEmail>[0]) => requestReceivedEmail(input, { locale }),
  requestApproved: ({
    locale: own,
    ...input
  }: Parameters<typeof requestApprovedEmail>[0] & { locale?: string | undefined }) =>
    requestApprovedEmail(input, { locale: localeOr(own, locale) }),
  requestRejected: ({
    locale: own,
    ...input
  }: Parameters<typeof requestRejectedEmail>[0] & { locale?: string | undefined }) =>
    requestRejectedEmail(input, { locale: localeOr(own, locale) }),
});

/**
 * The domain services for one caller. This is where the tenant repositories (and Better Auth)
 * meet the ports `@capp/core` declares: an implementation that drifts from its port stops
 * compiling here.
 */
export const createServices = ({
  actor,
  tenantDb,
  auth,
  headers,
}: Pick<AppContext, "auth" | "headers"> & { actor: Actor; tenantDb: TenantDb }) => {
  const profile = { getProfile: async () => parseOrgProfile(await tenantDb.organization()) };
  const bookkeeping = createBookkeepingService({
    actor,
    repo: tenantDb.bookkeeping,
    directory: tenantDb.directory,
    fleet: tenantDb.fleet,
    courses: tenantDb.courses,
    profile,
    cardTypes: tenantDb.membership,
    newId,
  });
  return {
    directory: createDirectoryService({
      actor,
      directory: tenantDb.directory,
      repo: tenantDb.bookkeeping,
      courses: tenantDb.courses,
      staff: createStaffAccess(auth, headers, actor.organizationId),
      crm: tenantDb.crm,
      profile,
    }),
    people: createImportService({
      actor,
      directory: tenantDb.directory,
      crm: tenantDb.crm,
      membership: tenantDb.membership,
      bookkeeping,
      profile,
      newId,
    }),
    crm: createCrmService({
      actor,
      crm: tenantDb.crm,
      directory: tenantDb.directory,
      profile,
    }),
    fleet: createFleetService({ actor, fleet: tenantDb.fleet }),
    courses: createCoursesService({
      actor,
      courses: tenantDb.courses,
      bookkeeping: tenantDb.bookkeeping,
      submit: bookkeeping.submit,
      profile,
      newId,
    }),
    bookkeeping,
    books: createBooksService({
      actor,
      repo: tenantDb.bookkeeping,
      directory: tenantDb.directory,
      fleet: tenantDb.fleet,
      courses: tenantDb.courses,
      profile,
      reports: bookkeeping,
      // Exports are Italian fiscal documents: their narration is Italian whatever the user's language.
      describe: (summary) => summarizeOperation(summary, { locale: "it" }),
    }),
    apiKeys: createApiKeyService({ actor, repo: tenantDb.apiKeys, newId }),
    portal: createPortalService({
      actor,
      membership: tenantDb.membership,
      directory: tenantDb.directory,
      bookkeeping: tenantDb.bookkeeping,
      fleet: tenantDb.fleet,
      courses: tenantDb.courses,
      profile,
      crm: tenantDb.crm,
      newId,
    }),
  };
};

export const createMembershipServicesForOrg = (deps: {
  actor: Actor;
  db: AppContext["db"];
  tenantDb: TenantDb;
  tenantStorage: AppContext["storage"];
  auth: AppContext["auth"];
  headers: Headers;
  email: AppContext["email"];
  waitUntil: AppContext["waitUntil"];
  appUrl: string;
  orgSlug: string;
}) => {
  const profile = { getProfile: async () => parseOrgProfile(await deps.tenantDb.organization()) };
  const locale = getLocale();
  const bookkeeping = createBookkeepingService({
    actor: deps.actor,
    repo: deps.tenantDb.bookkeeping,
    directory: deps.tenantDb.directory,
    fleet: deps.tenantDb.fleet,
    courses: deps.tenantDb.courses,
    profile,
    cardTypes: deps.tenantDb.membership,
    newId,
  });
  const membership = createMembershipService({
    actor: deps.actor,
    repo: deps.tenantDb.membership,
    directory: deps.tenantDb.directory,
    storage: deps.tenantStorage,
    profile,
    bookkeeping: deps.tenantDb.bookkeeping,
    submit: bookkeeping.submit,
    email: deps.email,
    waitUntil: deps.waitUntil,
    appUrl: deps.appUrl,
    orgSlug: deps.orgSlug,
    emails: {
      medicalCertReviewed: async ({ to, ...input }) =>
        medicalCertReviewedEmail(input, {
          locale: localeOr((await findUserLocale(deps.db, to))?.locale, locale),
        }),
    },
    newId,
  });
  const requests = createMembershipRequestsService({
    actor: deps.actor,
    membership: deps.tenantDb.membership,
    directory: deps.tenantDb.directory,
    bookkeeping: deps.tenantDb.bookkeeping,
    fleet: deps.tenantDb.fleet,
    courses: deps.tenantDb.courses,
    storage: deps.tenantStorage,
    profile,
    staff: createStaffAccess(deps.auth, deps.headers, deps.actor.organizationId),
    crm: deps.tenantDb.crm,
    email: deps.email,
    waitUntil: deps.waitUntil,
    appUrl: deps.appUrl,
    orgSlug: deps.orgSlug,
    emails: buildRequestEmails(locale),
    newId,
  });
  return { membership, requests };
};
