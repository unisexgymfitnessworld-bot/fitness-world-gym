import { expect, test, type Page } from "@playwright/test";

async function openTrainerDesk(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByText("Preview mode is on.")).toBeVisible();
  await page.getByPlaceholder("trainer@fitnessworld.in").fill("trainer@example.test");
  await page.locator('input[type="password"]').fill("preview-password");
  await page.getByRole("button", { name: "Open Trainer Desk" }).click();
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#gym-members"]:visible').first().click();
}

test("trainer adds a partly paid member, collects the balance, and confirms a renewal", async ({ page }) => {
  await openTrainerDesk(page);

  await expect(page.getByRole("button", { name: "Add member" })).toBeVisible();
  await page.getByRole("button", { name: "Add member" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Maya Lifecycle");
  await page.getByLabel("Phone", { exact: true }).fill("9876543210");
  await page.getByRole("combobox", { name: "Plan Type" }).selectOption("2 Months");
  await page.getByLabel("Start Date", { exact: true }).fill("2026-12-01");
  await page.getByLabel("Fees", { exact: true }).fill("2400");
  await page.getByRole("combobox", { name: "Payment Status" }).selectOption("Partially Paid");
  await page.getByLabel("Partial Paid Amount", { exact: true }).fill("900");
  await expect(page.getByText("₹1500", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Plan End Date (Auto)")).toHaveValue("2027-02-01");
  await page.getByRole("button", { name: "Add Member", exact: true }).click();

  const memberSearch = page.getByRole("textbox", { name: "Search members", exact: true });
  await expect(memberSearch).toBeVisible();
  await memberSearch.fill("Maya Lifecycle");
  await page.getByRole("button", { name: "View full profile for Maya Lifecycle" }).click();
  await expect(page.getByText("Payment Desk")).toBeVisible();
  await expect(page.getByText("₹1,500", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("No renewal history saved yet.")).toBeVisible();

  await page.getByLabel("Amount", { exact: true }).fill("1500");
  await page.getByRole("button", { name: "Save receipt" }).click();
  await expect(page.getByText("₹0", { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Renew", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Renew Membership" })).toBeVisible();
  await page.getByRole("combobox", { name: "New Plan Type" }).selectOption("2 Months");
  await page.getByRole("combobox", { name: "Payment Status" }).selectOption("Partially Paid");
  await page.getByLabel(/Amount Collected/).fill("800");
  await page.getByRole("button", { name: "Confirm Renewal" }).click();

  await expect(page.getByText("2 Months to 2 Months")).toBeVisible();
  await expect(page.getByText("Partially Paid").first()).toBeVisible();
  await expect(page.getByText("₹1,600", { exact: true }).first()).toBeVisible();
});

test("invalid member phone is rejected before a record is saved", async ({ page }) => {
  await openTrainerDesk(page);
  await page.getByRole("button", { name: "Add member" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Invalid Phone Member");
  await page.getByLabel("Phone", { exact: true }).fill("123");
  await page.getByRole("button", { name: "Add Member", exact: true }).click();
  await expect(page.getByText("Phone must be exactly 10 digits")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Add Member" })).toBeVisible();
});

test("trainer records member contact and WhatsApp PDF receipt consent", async ({ page }) => {
  await openTrainerDesk(page);
  await page.getByRole("button", { name: "Add member" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Receipt Consent Member");
  await page.getByLabel("Phone", { exact: true }).fill("9876543211");
  await page.getByLabel("Email (optional)", { exact: true }).fill("receipt.member@example.test");
  await page.getByLabel("WhatsApp payment receipts agreed", { exact: true }).check();
  await page.getByRole("button", { name: "Add Member", exact: true }).click();

  const memberSearch = page.getByRole("textbox", { name: "Search members", exact: true });
  await memberSearch.fill("Receipt Consent Member");
  await page.getByRole("button", { name: "View full profile for Receipt Consent Member" }).click();
  await expect(page.getByText("receipt.member@example.test", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Email (optional)", { exact: true })).toHaveValue("receipt.member@example.test");
  await expect(page.getByLabel("WhatsApp payment receipts agreed", { exact: true })).toBeChecked();
});

test("overview shows activity trends and direct member import", async ({ page }) => {
  await openTrainerDesk(page);
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#overview"]:visible').first().click();

  await expect(page.getByRole("heading", { name: "Visits and new members" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import member sheet" })).toBeVisible();
  await page.getByRole("button", { name: "Import member sheet" }).click();
  await expect(page.getByRole("dialog", { name: "Import member sheet" })).toBeVisible();
  await expect(page.getByLabel("Choose a Google Sheets CSV or Excel member sheet")).toBeVisible();
});

test("quick search matches registration and formatted phone, then opens the member", async ({ page }) => {
  await openTrainerDesk(page);
  const mobileSearchButton = page.getByRole("button", { name: "Search members" });
  if (await mobileSearchButton.isVisible()) await mobileSearchButton.click();
  const search = page.getByRole("textbox", { name: "Quick search" });
  await search.fill("FW 001");
  const results = page.getByRole("listbox", { name: "Member search results" });
  const firstResult = mobileSearchButton.isVisible()
    ? page.getByRole("button", { name: /FW-001.*Arun Prakash/ })
    : results.getByRole("button").first();
  await expect(firstResult).toContainText("Arun Prakash");

  await search.fill("+91 98765 43210");
  await expect(firstResult).toContainText("Arun Prakash");
  await search.press("Enter");
  await expect(page.getByText("Payment Desk")).toBeVisible();
});

test("trainer imports multiple standard members from Excel-style CSV without the couple-only bulk API", async ({ page }) => {
  await openTrainerDesk(page);
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#overview"]:visible').first().click();
  await page.getByRole("button", { name: "Import member sheet" }).click();
  await expect(page.getByRole("heading", { name: "Bring in your member sheet" })).toBeVisible();
  const csv = [
    "Name,Phone,Email,Age,Gender,Join Date,Weight (kg),Height (cm),Goal,Plan Type,Start Date,Plan Renewal Date,Fees,Payment Status,Amount Paid,Balance Amount,Payment Date,Payment Method,Training Type,Address",
    "Import Asha,9876500081,,28,Female,2027-01-01,62,165,Weight Loss,1 Month,2027-01-01,2027-02-01,1200,Pending,0,1200,,Cash,General,",
    "Import Bala,9876500082,,32,Male,2027-01-01,78,174,General Fitness,3 Months,2027-01-01,2027-04-01,3000,Pending,0,3000,,UPI,General,",
  ].join("\n");
  await page.getByLabel("Choose a Google Sheets CSV or Excel member sheet").setInputFiles({
    name: "member-import.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(page.getByRole("button", { name: "Import 2 profiles" })).toBeVisible();
  await page.getByRole("button", { name: "Import 2 profiles" }).click();
  await expect(page.getByRole("status")).toContainText("Added 2 member profiles", { timeout: 15000 });

  await page.getByRole("button", { name: "Close Import member sheet" }).click();
  if (await page.getByRole("button", { name: "Open gym menu" }).isVisible()) await page.getByRole("button", { name: "Open gym menu" }).click();
  await page.locator('a[href="#gym-members"]:visible').first().click();
  const memberSearch = page.getByRole("textbox", { name: "Search members", exact: true });
  await memberSearch.fill("Import Asha");
  await expect(page.getByRole("button", { name: "View full profile for Import Asha" })).toBeVisible();
});
