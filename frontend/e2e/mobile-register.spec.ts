import { expect, test } from "@playwright/test";

test("mobile register stays within the viewport and keeps member rows compact", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "Mobile viewport only");
  await page.goto("/");
  await page.getByPlaceholder("trainer@fitnessworld.in").fill("trainer@example.test");
  await page.locator('input[type="password"]').fill("preview-password");
  await page.getByRole("button", { name: "Open Trainer Desk" }).click();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#gym-members"]:visible').first().click();
  await page.getByRole("button", { name: "Add member" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Compact Mobile Member");
  await page.getByLabel("Phone", { exact: true }).fill("9876543210");
  await page.getByLabel("Fees", { exact: true }).fill("1200");
  await page.getByRole("button", { name: "Add Member", exact: true }).click();

  const member = page.locator("#member-register article").filter({ hasText: "Compact Mobile Member" });
  await expect(member).toBeVisible();
  await expect(member.getByText("₹1,200 due")).toBeVisible();
  expect((await member.boundingBox())!.height).toBeLessThan(135);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(member).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);
  await page.setViewportSize({ width: 320, height: 700 });

  await member.getByText("Actions").click();
  await expect(member.getByRole("button", { name: "Edit member details for Compact Mobile Member" })).toBeVisible();
  await page.getByRole("button", { name: "Open profile settings" }).click();
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("desktop register shows the essential columns without page overflow", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1024, "Desktop viewport only");
  await page.goto("/");
  await page.getByPlaceholder("trainer@fitnessworld.in").fill("trainer@example.test");
  await page.locator('input[type="password"]').fill("preview-password");
  await page.getByRole("button", { name: "Open Trainer Desk" }).click();
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#gym-members"]:visible').first().click();
  const table = page.locator("#member-register table");
  await expect(table).toBeVisible();
  await expect(table.getByRole("columnheader")).toHaveCount(7);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});
