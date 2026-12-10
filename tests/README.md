# End To End Testing

In SEDs we use [Playwright] (https://playwright.dev/) for End-to-End (E2E) testing

- Playwright is an open source testing tool for web applications
- We define End-to-End (E2E) testing as a software testing methodology that validates a fully integrated system and its workflows from the beginning to the end.

## Configuration

Playwright is configured in `playwright.config.ts`.

- See [Playwright Configuration Docs](https://playwright.dev/docs/test-configuration)

## Writing Tests

- Tests are written in TypeScript and are located in the `tests/e2e/` directory
- Test files use the ``.spec.ts` extension.

## Executing The Tests

### Setup

Before running the tests ensure the following has been done:

#### Verify that you have an up to date .env

- Run `./run update-env` from the project root

#### Install browsers

- Run `yarn playwright install --with-deps chromium` of of the `tests/` directory

### Run The Tests

#### Headless

- Run `yarn playwright test` out of the `tests/` directory

#### JWT verification test

The opt-in `e2e/api/jwt.spec.ts` suite follows the HCBS JWT tests: it checks a
valid token, an unsigned request, a different state, an unsigned JWT, a rebuilt
JWT, and a tampered membership claim. The forms endpoint reads data but does not
change it. Use a non-production state user and never commit credentials into source.

Set `JWT_TEST_ENABLED=true` and `JWT_TEST_TOKEN` to that user's current Cognito
ID token, and `JWT_TEST_STATE` to the state assigned to that user in SEDS. The
user must have an existing SEDS user record with the state role, not an admin
or business role. For a deployed environment, also set `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` to the temporary Cognito
identity-pool credentials for the same user; optionally set `AWS_REGION` (the
default is `us-east-1`) and set `BASE_URL` to the deployed UI URL. The test signs
each request separately so API Gateway accepts the request signature and the
API can reject the forged JWT.

For MiniStack, set `JWT_TEST_LOCAL=true` instead of AWS credentials. Start the
local stack first and obtain a local user's ID token. To run against an
already-running local stack or a deployed environment, set `CI=true` so
Playwright reuses the existing server:

```sh
CI=true yarn playwright test e2e/api/jwt.spec.ts
```

The test is skipped unless explicitly enabled. Tokens and temporary credentials
expire, so refresh them before running the test.

#### With Testing UI

- Run `yarn playwright test --ui` out of the `tests/` directory
