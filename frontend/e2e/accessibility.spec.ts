import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function openTrainerDesk(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByText("Preview mode is on.")).toBeVisible();
  await page.getByPlaceholder("trainer@fitnessworld.in").fill("trainer@example.test");
  await page.locator('input[type="password"]').fill("preview-password");
  await page.getByRole("button", { name: "Open Trainer Desk" }).click();
  await expect(page.getByRole("button", { name: "Add member" })).toBeVisible();
}

async function expectAccessible(page: Page, scope = "the current page"): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze();

  const summary = results.violations.map(({ id, impact, nodes }) => ({
    id,
    impact,
    nodes: nodes.map(({ target, any }) => ({ target, data: any.map(({ data }) => data) })),
  }));
  expect(summary, `Accessibility violations in ${scope}:\n${JSON.stringify(summary, null, 2)}`).toEqual([]);
}

test("login and trainer member form meet automated accessibility checks", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  // Let the purposeful first-run entrance motion finish before measuring text contrast.
  await page.waitForTimeout(700);
  await expectAccessible(page, "sign-in screen");

  await openTrainerDesk(page);
  // Let the dashboard and its staggered data cards reach their resting state before measuring contrast.
  await page.waitForTimeout(1200);
  await expectAccessible(page, "trainer dashboard");

  const addMemberButton = page.getByRole("button", { name: "Add member" });
  await addMemberButton.click();
  const dialog = page.getByRole("dialog", { name: "Add Member" });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(600);
  await expectAccessible(page, "add member dialog");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Open profile settings" }).click();
  const settingsDialog = page.getByRole("dialog", { name: "Fitness World Settings" });
  await expect(settingsDialog).toBeVisible();
  await page.waitForTimeout(450);
  await expectAccessible(page, "settings dialog");

  await page.keyboard.press("Escape");
  await expect(settingsDialog).toBeHidden();
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#gym-members"]:visible').first().click();
  await page.getByRole("button", { name: "View full profile for Arun Prakash" }).click();
  await expect(page.getByRole("heading", { name: "Arun Prakash" })).toBeVisible();
  // Profile sections enter with staggered motion; wait for the last section to reach full opacity.
  await page.waitForTimeout(1100);
  await expectAccessible(page, "member profile");

  await page.getByRole("button", { name: "SMS", exact: true }).click();
  const messageDialog = page.getByRole("dialog", { name: "Message Member" });
  await expect(messageDialog).toBeVisible();
  await page.waitForTimeout(450);
  await expectAccessible(page, "message member dialog");
});

test("member form traps keyboard focus and restores it after Escape", async ({ page }) => {
  await openTrainerDesk(page);
  const addMemberButton = page.getByRole("button", { name: "Add member" });
  await addMemberButton.focus();
  await expect(addMemberButton).toBeFocused();
  await addMemberButton.click();

  const dialog = page.getByRole("dialog", { name: "Add Member" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close member form" })).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Tab");
  await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(addMemberButton).toBeFocused();
});

test("skip link moves keyboard focus to the main trainer content", async ({ page }) => {
  await page.goto("/");
  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await page.keyboard.press("Tab");
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
});

test("login welcome layout keeps the gym banner above the message and avoids image overlap on mobile", async ({ page }) => {
  await page.goto("/");
  const banner = page.locator(".login-brand-sign");
  const copy = page.locator(".login-welcome-copy");
  const features = page.locator(".login-promo-facts");
  const trainer = page.locator(".login-trainer-art");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(banner).toBeVisible();
    await expect(copy).toBeVisible();
    const bannerBox = await banner.boundingBox();
    const copyBox = await copy.boundingBox();
    const featuresBox = await features.boundingBox();
    const trainerBox = await trainer.boundingBox();
    if (!bannerBox || !copyBox || !featuresBox || !trainerBox) throw new Error(`Login content was not laid out at ${width}px.`);
    expect(bannerBox.y + bannerBox.height).toBeLessThan(copyBox.y);
    expect(featuresBox.y).toBeGreaterThanOrEqual(copyBox.y + copyBox.height);
    expect(trainerBox.x).toBeGreaterThanOrEqual(copyBox.x + copyBox.width - 4);
    await expect(banner.locator("img")).toHaveCSS("object-fit", "contain");
    const featureWidths = await features.locator(":scope > div").evaluateAll((items) => items.map((item) => item.scrollWidth <= item.clientWidth));
    expect(featureWidths, `Feature chips should fit at ${width}px.`).toEqual([true, true, true]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("dashboard overview uses the Fitness World banner and keeps its key measures visible", async ({ page }) => {
  await openTrainerDesk(page);
  const banner = page.locator(".gym-hero-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Fitness World · Daily overview");
  await expect.poll(() => banner.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain("fitness-world-banner.jpeg");
  await expect(page.getByText("Active members", { exact: true })).toBeVisible();
  await expect(page.getByText("Payment follow-ups", { exact: true })).toBeVisible();
  await expect(page.getByText("Renew soon", { exact: true })).toBeVisible();
  await expect(page.getByText("Received this month", { exact: true }).first()).toBeVisible();
});
