import type { AppEnv } from "@capp/config/env";
import {
  canGrant,
  createTenantStorage,
  type EmailPort,
  emptyTenantStorage,
  parseOrgProfile,
  type StoragePort,
  type WaitUntilFn,
} from "@capp/core";
import {
  type Db,
  deleteOrganization,
  findMembership,
  findUserLocale,
  linkInvitedParty,
  schema,
  seedOrganization,
  seedSailingStarterPack,
} from "@capp/db";
import { baseLocale, getLocale, isSupportedLocale } from "@capp/i18n";
import { invitationEmail, magicLinkEmail, resetPasswordEmail, verificationEmail } from "@capp/i18n/emails";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { magicLink, organization } from "better-auth/plugins";
import { roles } from "./roles.ts";

/** The stored `user.locale` of a row Better Auth hands to a callback (typed there without it). */
const localeOf = (user: object) => ("locale" in user && isSupportedLocale(user.locale) ? user.locale : baseLocale);

/**
 * Builds a Better Auth instance for one request. No module-level singleton: on Workers the
 * database handle and bindings only exist inside a request.
 *
 * Ready to extend: add `apiKey()` / `mcp()` to `plugins` (and their tables to the schema), then
 * teach `resolveSession` in `@capp/api` to accept the new credential.
 */
export function createAuth(deps: {
  db: Db;
  env: AppEnv;
  email: EmailPort;
  storage: StoragePort;
  waitUntil: WaitUntilFn;
}) {
  const { db, env, email, storage, waitUntil } = deps;
  const production = env.NODE_ENV === "production";
  // Emails are sent in the background so a slow provider never delays (or times) the response.
  // Every message below is built with an explicit `{ locale }` for its recipient: the request that
  // triggers an email says nothing about who will read it.
  const send = (to: string, message: ReturnType<typeof verificationEmail>) =>
    waitUntil(
      // Nobody is waiting for the answer: without this line a mail that is refused leaves no trace.
      email.send({ to, ...message }).catch((error) => console.error("Sending an email failed", String(error))),
    );

  /** The directory's ceiling on who grants what, for Better Auth's own invitation endpoints too. */
  const assertCanGrant = async (userId: string, orgSlug: string, role: string) => {
    const actorRole = (await findMembership(db, userId, orgSlug))?.role ?? "";
    if (!canGrant(actorRole, role))
      throw new APIError("FORBIDDEN", { message: `Only an owner can manage ${role} access` });
  };

  return betterAuth({
    appName: "capp",
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    // `input: false`: only `user.updateLocale` (validated) may change it, never a sign-up or profile payload.
    user: { additionalFields: { locale: { type: "string", defaultValue: baseLocale, input: false } } },
    // A new account starts in the language its sign-up request was made in (cookie, then Accept-Language).
    databaseHooks: { user: { create: { before: async (user) => ({ data: { ...user, locale: getLocale() } }) } } },
    emailAndPassword: {
      enabled: true,
      // Flip AUTH_REQUIRE_EMAIL_VERIFICATION=true in production to block unverified sign-ins.
      requireEmailVerification: env.AUTH_REQUIRE_EMAIL_VERIFICATION,
      sendResetPassword: async ({ user, url }) =>
        send(user.email, resetPasswordEmail({ name: user.name, url }, { locale: localeOf(user) })),
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) =>
        send(user.email, verificationEmail({ name: user.name, url }, { locale: localeOf(user) })),
    },
    // Roles change and logins are removed through the directory only, which keeps the last owner
    // and the ceiling above; it calls these endpoints on the server, where this does not apply.
    disabledPaths: ["/organization/update-member-role", "/organization/remove-member"],
    plugins: [
      magicLink({
        sendMagicLink: async ({ email: to, url }) => {
          const locale = localeOf((await findUserLocale(db, to)) ?? {});
          send(to, magicLinkEmail({ url }, { locale }));
        },
      }),
      organization({
        roles,
        organizationHooks: {
          beforeCreateInvitation: async ({ invitation, inviter, organization: org }) =>
            assertCanGrant(inviter.id, org.slug, invitation.role),
          beforeCancelInvitation: async ({ invitation, cancelledBy, organization: org }) =>
            assertCanGrant(cancelledBy.id, org.slug, invitation.role),
          // Every organization starts with its jurisdiction baseline (chart of accounts, base card
          // type, default consent purposes). Optional starter packs opt in via `metadata.starterPack`.
          afterCreateOrganization: async ({ organization: created }) => {
            try {
              // Better Auth hands the metadata over parsed; the profile reads it as it is stored.
              const rawMeta =
                created.metadata && typeof created.metadata === "object"
                  ? (created.metadata as Record<string, unknown>)
                  : null;
              const metadata = rawMeta ? JSON.stringify(rawMeta) : null;
              const { modules } = parseOrgProfile({ name: created.name, metadata });
              await seedOrganization(db, created.id);
              if (rawMeta?.starterPack === "it-sailing") {
                await seedSailingStarterPack(db, created.id, modules);
              }
            } catch (error) {
              await deleteOrganization(db, created.id);
              throw error;
            }
          },
          // Better Auth deletes the members, then the invitations, then the organization, each on its
          // own: a failure in between would leave an organization nobody can open. One statement
          // removes everything or nothing, and Better Auth's then find nothing left to delete.
          beforeDeleteOrganization: async ({ organization: { id } }) => {
            await deleteOrganization(db, id);
            // It is gone either way; files left behind have to be removed by hand.
            await emptyTenantStorage(createTenantStorage(storage, id)).catch((error) =>
              console.error("Deleting an organization's files failed", id, String(error)),
            );
          },
          // An invitation sent from the directory links the new login to the person it was for.
          afterAcceptInvitation: async ({ invitation, user }) =>
            linkInvitedParty(db, {
              organizationId: invitation.organizationId,
              invitationId: invitation.id,
              userId: user.id,
            }),
        },
        sendInvitationEmail: async ({ id, email: to, inviter, organization: org }) => {
          const url = `${env.APP_URL}/auth/accept-invitation?id=${encodeURIComponent(id)}`;
          // The invitee may not have an account yet: their language if they do, else the inviter's.
          const locale = localeOf((await findUserLocale(db, to)) ?? inviter.user);
          send(to, invitationEmail({ inviterName: inviter.user.name, orgName: org.name, url }, { locale }));
        },
      }),
    ],
    // Stored in the `rate_limit` table: no KV, and it keeps working when self-hosted.
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
      backgroundTasks: { handler: (promise) => waitUntil(promise) },
      useSecureCookies: production,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: production },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
export { createStaffAccess } from "./staff-access.ts";
