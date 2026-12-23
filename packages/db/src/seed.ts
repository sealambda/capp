import { hashPassword } from "better-auth/crypto";
import type { Db } from "./index.ts";
import { account, dirParties, dirPartyContacts, invitation, member, organization, user } from "./schema.ts";
import { seedOrganization, seedSailingStarterPack } from "./seed/index.ts";

/** Demo data shared by `pnpm db:seed`, integration tests and E2E tests. */
export const demo = {
  password: "password123",
  users: [
    { id: "usr_alice", name: "Alice", email: "alice@example.com" },
    { id: "usr_bob", name: "Bob", email: "bob@example.com" },
    { id: "usr_sara", name: "Sara", email: "sara@example.com" },
    { id: "usr_ivo", name: "Ivo", email: "ivo@example.com" },
    { id: "usr_marco", name: "Marco", email: "marco@example.com" },
  ],
  organizations: [
    { id: "org_acme", name: "Acme", slug: "acme", ownerId: "usr_alice" },
    { id: "org_globex", name: "Globex", slug: "globex", ownerId: "usr_bob" },
  ],
  /** Acme's roles: Alice (owner) treasurer, Sara secretary, Ivo instructor, Marco portal-only member. */
  members: [
    { id: "mem_acme_sara", organizationId: "org_acme", userId: "usr_sara", role: "admin" },
    { id: "mem_acme_ivo", organizationId: "org_acme", userId: "usr_ivo", role: "instructor" },
    { id: "mem_acme_marco", organizationId: "org_acme", userId: "usr_marco", role: "member" },
  ],
  parties: [
    {
      id: "pty_acme_ivo",
      organizationId: "org_acme",
      userId: "usr_ivo",
      kind: "person",
      displayName: "Ivo Istruttore",
      firstName: "Ivo",
      lastName: "Istruttore",
      tagsJson: '["member","instructor"]',
    },
    {
      id: "pty_acme_marco",
      organizationId: "org_acme",
      userId: "usr_marco",
      kind: "person",
      displayName: "Marco Socio",
      firstName: "Marco",
      lastName: "Socio",
      tagsJson: '["member"]',
    },
    {
      id: "pty_acme_cantiere",
      organizationId: "org_acme",
      kind: "organization",
      displayName: "Cantiere Nautico Demo",
      tagsJson: '["supplier"]',
    },
  ],
} as const;

/** Idempotent: fixed ids + ON CONFLICT DO NOTHING, so it is safe to run on every `pnpm dev`. */
export async function seed(db: Db) {
  const password = await hashPassword(demo.password);
  const now = new Date();
  await db
    .insert(user)
    .values(demo.users.map((row) => ({ ...row, emailVerified: true })))
    .onConflictDoNothing();
  await db
    .insert(account)
    .values(
      demo.users.map((row) => ({
        id: `acc_${row.id}`,
        accountId: row.id,
        providerId: "credential",
        userId: row.id,
        password,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing();
  await db
    .insert(organization)
    .values(demo.organizations.map(({ ownerId: _, ...row }) => ({ ...row, createdAt: now })))
    .onConflictDoNothing();
  await db
    .insert(member)
    .values(
      [
        ...demo.organizations.map((row) => ({
          id: `mem_${row.id}`,
          organizationId: row.id,
          userId: row.ownerId,
          role: "owner",
        })),
        ...demo.members,
      ].map((row) => ({ ...row, createdAt: now })),
    )
    .onConflictDoNothing();
  for (const { id } of demo.organizations) {
    await seedOrganization(db, id);
    await seedSailingStarterPack(db, id);
  }
  await db
    .insert(dirParties)
    .values([...demo.parties])
    .onConflictDoNothing();
  await db
    .insert(dirPartyContacts)
    .values([
      {
        id: "cnt_pty_acme_marco_email",
        organizationId: "org_acme",
        partyId: "pty_acme_marco",
        channel: "email",
        value: "marco@example.com",
        label: "personal",
        isPreferred: true,
      },
    ])
    .onConflictDoNothing();
}

export interface DemoOrgShellSpec {
  organization: { id: string; name: string; slug: string; metadata: string };
  users: readonly { id: string; name: string; email: string; locale?: string }[];
  members: readonly { id: string; organizationId: string; userId: string; role: string }[];
  password: string;
}

/**
 * Idempotently creates a standalone demo organization, its logins, memberships, and Italian ASD
 * chart of accounts/prices/catalog, and nothing else: it also runs against production. The logins
 * outlive the organization, so seeding again gives them the new password.
 */
export async function seedDemoOrgShell(db: Db, spec: DemoOrgShellSpec) {
  const password = await hashPassword(spec.password);
  const now = new Date();
  if (spec.users.length > 0) {
    await db
      .insert(user)
      .values(
        spec.users.map((row) => ({
          id: row.id,
          name: row.name,
          email: row.email,
          emailVerified: true,
          locale: row.locale ?? "en",
        })),
      )
      .onConflictDoNothing();
    await db
      .insert(account)
      .values(
        spec.users.map((row) => ({
          id: `acc_${row.id}`,
          accountId: row.id,
          providerId: "credential",
          userId: row.id,
          password,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({ target: account.id, set: { password, updatedAt: now } });
  }
  await db
    .insert(organization)
    .values({ ...spec.organization, createdAt: now })
    .onConflictDoNothing();
  if (spec.members.length > 0) {
    await db
      .insert(member)
      .values(spec.members.map((row) => ({ ...row, createdAt: now })))
      .onConflictDoNothing();
  }
  await seedOrganization(db, spec.organization.id);
  await seedSailingStarterPack(db, spec.organization.id);
}

/** Inserts a pending Better Auth invitation row so demo membership approvals link cleanly. */
export async function seedDemoInvitation(
  db: Db,
  row: { id: string; organizationId: string; email: string; role: string; inviterId: string; expiresAt: Date },
) {
  await db
    .insert(invitation)
    .values({ ...row, status: "pending", createdAt: new Date() })
    .onConflictDoNothing();
}
