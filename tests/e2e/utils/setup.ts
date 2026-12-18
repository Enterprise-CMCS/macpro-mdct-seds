import { test as setup, expect } from "@playwright/test";
import users from '../../../services/ui-auth/libs/users.json';
import { AUTH_DIR, ENV_DIR, PASSWORD } from './consts';
import * as fs from 'node:fs';

setup("get environment config", async ({ request }) => {
  setup.skip(isEnvValid(`${ENV_DIR}env.json`), `Valid environment config already exists`);
  const envResponse = await request.get("/env-config.js");
  expect(envResponse).toBeOK();

  // Transforming the response text so that it can be parsed and stringified as JSON
  const respText = await envResponse.text();
  const jsonString = respText
    .replace(/^window\._env_\s*=\s*/, ``)
    .replace(/;\s*$/, ``)
    .replaceAll(/^\s*(\w+):/gm, `"$1":`)
    .replaceAll(/,\s*}/g, `}`);
  const parsedEnv = JSON.parse(jsonString);

  fs.mkdirSync(ENV_DIR, { recursive: true })
  fs.writeFileSync(`${ENV_DIR}env.json`, JSON.stringify(parsedEnv));
});

setup.describe("Authenticate test users with Cognito", () => {
  for (const { username } of users) {
    const partialUsername = username.replace("@test.com", "");
    const authFilePath = `${AUTH_DIR}${partialUsername}.json`;
    setup(`${partialUsername}`, async ({ page }) => {
      setup.skip(isAuthValid(authFilePath), `Valid auth exists for ${partialUsername}`);
      await page.goto("/");
      await page.getByRole("textbox", { name: "email" }).fill(username);
      await page.getByRole("textbox", { name: "password" }).fill(PASSWORD);
      await Promise.all([
        page.getByRole("button", { name: "Login", exact: true }).click(),
        page.waitForResponse((response) => response.url().includes("/determineCurrentUser") && response.request().method() === "POST" && response.status() === 200)
      ]);
      await page.context().storageState({ path: authFilePath });
    });
  }
});

export function isAuthValid(authFilePath: string): boolean {
  if (!fs.existsSync(authFilePath)) return false; // Does the file exist?
  const stats = fs.statSync(authFilePath);
  const ageMs = Date.now() - stats.mtimeMs;
  const maxAgeMs = 25 * 60 * 1000; // Tokens expire after 30 minutes, to err on the side of caution we consider them valid for 25 minutes
  return stats.size > 0 && ageMs < maxAgeMs; // Is the file non-empty and is it younger than 25 minutes?
}

export function isEnvValid(envFilepath: string): boolean {
  if (!fs.existsSync(envFilepath)) return false; // Does the file exist?
  const stats = fs.statSync(envFilepath);
  return stats.size > 0; // Is the file non-empty?
}
