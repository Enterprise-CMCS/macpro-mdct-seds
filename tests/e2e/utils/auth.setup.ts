import { test, expect } from "@playwright/test";
test("authenticate as user", async ({ page }) => {
  await page.goto("/");
  const emailInput = page.getByRole("textbox", { name: "email" });
  const passwordInput = page.getByRole("textbox", { name: "password" });
  const loginButton = page.getByRole("button", { name: "Login", exact: true });
  await emailInput.fill(process.env.TEST_USER_NAME!);
  await passwordInput.fill(process.env.TEST_USER_PASSWORD!);
  await loginButton.click();
  const profileMenu = page.getByRole("button", { name: "My Profile" });
  await expect(profileMenu).toBeVisible();

  const noStateHeading = page.getByRole("heading", {
    name: "This account is not",
  });
  if ((await noStateHeading.count()) > 0) {
    const stateDropdown = page.getByLabel("Please select your state:");
    await stateDropdown.selectOption("Alabama");
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Update User" }).click();
    await page.getByText("Welcome to SEDS").waitFor({ state: "visible" });
  }

  await page
    .context()
    .storageState({ path: "playwright/.auth/stateUser.json" });
});
