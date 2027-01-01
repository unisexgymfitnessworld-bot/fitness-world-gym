import { expect, test, type Page } from "@playwright/test";

async function openDesk(page: Page) {
  await page.goto("/");
  await page.getByPlaceholder("trainer@fitnessworld.in").fill("trainer@example.test");
  await page.locator('input[type="password"]').fill("preview-password");
  await page.getByRole("button", { name: "Open Trainer Desk" }).click();
}

test("mobile drawer dismisses from backdrop and releases scroll after settings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDesk(page);
  const menu = page.getByRole("button", { name: "Open gym menu" });
  const drawer = page.getByRole("dialog", { name: "Gym menu" });
  for (let i = 0; i < 3; i++) {
    await menu.click();
    await expect(drawer).toBeVisible();
    await page.mouse.click(385, 350);
    await expect(drawer).not.toBeVisible();
    await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe("");
  }
  await menu.click();
  await drawer.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Fitness World Settings" });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Trainer illustration 2" }).click();
  await expect(settings.getByRole("button", { name: "Trainer illustration 2" })).toHaveAttribute("aria-pressed", "true");
  await settings.getByRole("button", { name: "Save Profile Details" }).click();
  await settings.getByRole("button", { name: "Close Fitness World Settings" }).click();
  await expect(settings).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe("");
  await menu.click();
  await drawer.getByRole("link", { name: "Members" }).click();
  await expect(page).toHaveURL(/#gym-members$/);
});

test("desktop sidebar collapses and expands with accessible labels", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDesk(page);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.getByRole("navigation", { name: "Dashboard sections" }).getByRole("link", { name: "Performance" }).click();
  await expect(page).toHaveURL(/#gym-insights$/);
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
});
