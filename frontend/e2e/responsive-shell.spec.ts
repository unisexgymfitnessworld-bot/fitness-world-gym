import { expect, test } from "@playwright/test";

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`sign-in and navigation fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/");
    const banner = page.getByAltText("Fitness World gym exterior");
    await expect(banner).toBeVisible();
    await expect(page.getByRole("heading", { name: "Welcome to Fitness World." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Trainer Desk" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByPlaceholder("trainer@fitnessworld.in").fill("trainer@example.test");
    await page.locator('input[type="password"]').fill("preview-password");
    await page.getByRole("button", { name: "Open Trainer Desk" }).click();
    if (width < 1200) {
      const trigger = page.getByRole("button", { name: "Open gym menu" });
      await trigger.click();
      const drawer = page.getByRole("dialog", { name: "Gym menu" });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByText("Unavailable", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(drawer).not.toBeVisible();
      await expect(trigger).toBeFocused();
      await trigger.click();
      await drawer.getByRole("link", { name: "Members" }).click();
      await expect(drawer).not.toBeVisible();
      await expect(page).toHaveURL(/#gym-members$/);
    } else {
      await expect(page.getByRole("button", { name: "Open gym menu" })).not.toBeVisible();
      await expect(page.getByRole("navigation", { name: "Dashboard sections" })).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
