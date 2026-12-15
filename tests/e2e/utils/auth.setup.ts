import { expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { stateUser, stateUserAuthPath } from "./consts";

test("authenticate as state user", async ({ page }) => {
  const envPath = path.resolve(__dirname, "../../../.env");
  if (!process.env.LOCAL_COGNITO_PASSWORD && existsSync(envPath)) {
    loadEnvFile(envPath);
  }
  const password = process.env.LOCAL_COGNITO_PASSWORD;
  if (!password) {
    throw new Error(
      "LOCAL_COGNITO_PASSWORD is required in the environment or root .env; run ./run update-env from the project root"
    );
  }

  await page.goto("/");
  await page.getByRole("textbox", { name: "Email" }).fill(stateUser);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(
    page.getByTestId("Header").getByRole("button", {
      name: "My Profile",
    })
  ).toBeVisible();

  await page.goto("/register-state");
  const alreadyAssigned = page.getByRole("heading", {
    name: /This account has already been associated with a state: [A-Z]{2}/,
  });
  const unassigned = page.getByRole("heading", {
    name: "This account is not associated with any states",
  });
  await expect(alreadyAssigned.or(unassigned)).toBeVisible();
  if (await unassigned.isVisible()) {
    await page.getByLabel("Please select your state:").selectOption("CO");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Update User" }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goto("/register-state");
  }
  await expect(alreadyAssigned).toBeVisible();

  const state = (await alreadyAssigned.textContent())?.match(
    /\b[A-Z]{2}\b/
  )?.[0];
  if (!state) {
    throw new Error("Could not read the authenticated user's state");
  }
  await page.evaluate((userState) => {
    localStorage.setItem("sedsJwtTestState", userState);
  }, state);
  await page.context().storageState({ path: stateUserAuthPath });
});
