import { alice, expect, hydrated, signIn, signUp, test } from "./fixtures.ts";

test("sign up, create an organization, invite, switch organization, sign out", async ({ page, account, suffix }) => {
  const first = { name: `Acme ${suffix}`, slug: `acme-${suffix}` };
  const second = { name: `Globex ${suffix}`, slug: `globex-${suffix}` };

  await test.step("sign up", async () => {
    await signUp(page, account);
    await expect(page.getByRole("heading", { name: "Create your first organization" })).toBeVisible();
  });

  await test.step("create an organization", async () => {
    await page.getByLabel("Organization name").fill(first.name);
    await expect(page.getByLabel("URL")).toHaveValue(first.slug);
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(`/org/${first.slug}/bookkeeping`);
    await expect(page.getByRole("heading", { name: "Bookkeeping" })).toBeVisible();
  });

  await test.step("invite a member from their page in the directory; Settings lists who has not answered", async () => {
    await page.getByRole("link", { name: "Directory" }).click();
    await page.getByRole("button", { name: "Add someone" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("First name").fill("Invitee");
    await dialog.getByLabel("Last name").fill(suffix);
    await dialog.getByRole("button", { name: "Add someone" }).click();
    await page.getByRole("tab", { name: "Dashboard access" }).click();
    await page.getByLabel("Email", { exact: true }).fill(`invitee-${suffix}@example.com`);
    await page.getByRole("button", { name: "Send invitation" }).click();
    await expect(page.getByText("Invited", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByRole("tab", { name: "Access" }).click();
    await expect(page.getByLabel("Pending invitations")).toContainText(`invitee-${suffix}@example.com`);
  });

  await test.step("create and switch to a second organization", async () => {
    await page.getByRole("button", { name: /Switch organization/ }).click();
    await page.getByRole("menuitem", { name: "Create organization" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Organization name").fill(second.name);
    await dialog.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(`/org/${second.slug}/bookkeeping`);
  });

  await test.step("switch back to the first organization", async () => {
    await page.getByRole("button", { name: /Switch organization/ }).click();
    await page.getByRole("menuitem", { name: first.name }).click();
    await expect(page).toHaveURL(`/org/${first.slug}/bookkeeping`);
    await expect(page.getByRole("button", { name: /Switch organization/ })).toContainText(first.name);
  });

  await test.step("delete the second organization", async () => {
    await page.getByRole("button", { name: /Switch organization/ }).click();
    await page.getByRole("menuitem", { name: second.name }).click();
    await expect(page).toHaveURL(`/org/${second.slug}/bookkeeping`);
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Delete organization" }).click();
    const dialog = page.getByRole("dialog");
    const confirmation = dialog.getByLabel(`Type “${second.name}” to confirm`);
    await confirmation.fill(first.name);
    await dialog.getByRole("button", { name: "Delete organization" }).click();
    await expect(dialog.getByText("Type the name exactly as shown")).toBeVisible();
    await confirmation.fill(second.name);
    await dialog.getByRole("button", { name: "Delete organization" }).click();
    // Home sends its owner to the organization that is left.
    await expect(page.getByRole("button", { name: /Switch organization/ })).toContainText(first.name);
    await page.goto(`/org/${second.slug}/bookkeeping`);
    await expect(page.getByRole("heading", { name: "This page doesn’t exist" })).toBeVisible();
    await page.goto(`/org/${first.slug}/bookkeeping`);
    await hydrated(page);
  });

  await test.step("sign out", async () => {
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: /One workspace per team/ })).toBeVisible();
    await page.goto(`/org/${first.slug}/bookkeeping`);
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  });
});

test("a seeded user sees only their organization", async ({ page }) => {
  await signIn(page, alice);
  await expect(page).toHaveURL("/org/acme/bookkeeping");
  await expect(page.getByRole("button", { name: /Switch organization/ })).toContainText("Acme");

  // Bob's organization exists, but Alice is not a member: it is indistinguishable from a missing page.
  await page.goto("/org/globex/bookkeeping");
  await expect(page.getByRole("heading", { name: "This page doesn’t exist" })).toBeVisible();
});
