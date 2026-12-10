import { Sha256 } from "@aws-crypto/sha256-js";
import { expect, test } from "@playwright/test";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";

test.describe("API Gateway", () => {
  test.skip(
    process.env.JWT_TEST_ENABLED !== "true",
    "Set JWT_TEST_ENABLED=true and provide the test credentials"
  );

  let token: string;
  let baseUrl: URL;
  let otherStateUrl: URL;
  let signer: SignatureV4 | undefined;

  test.beforeEach(async ({ page }) => {
    token = process.env.JWT_TEST_TOKEN ?? "";
    const state = process.env.JWT_TEST_STATE;
    if (!token || !state) {
      throw new Error("JWT_TEST_TOKEN and JWT_TEST_STATE are required");
    }

    await page.goto("/");
    const apiUrl = await page.evaluate(
      () =>
        (window as typeof window & { _env_: { API_URL: string } })._env_.API_URL
    );
    if (!apiUrl)
      throw new Error("API_URL is missing from the application configuration");

    const otherState = state === "TX" ? "CO" : "TX";
    baseUrl = new URL(
      `${apiUrl.replace(/\/$/, "")}/forms/${state}/2026/1`,
      page.url()
    );
    otherStateUrl = new URL(
      `${apiUrl.replace(/\/$/, "")}/forms/${otherState}/2026/1`,
      page.url()
    );

    if (process.env.JWT_TEST_LOCAL === "true") {
      signer = undefined;
    } else {
      const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN } =
        process.env;
      if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY || !AWS_SESSION_TOKEN) {
        throw new Error(
          "Cognito identity pool credentials, including session token, are required"
        );
      }
      signer = new SignatureV4({
        service: "execute-api",
        region: process.env.AWS_REGION || "us-east-1",
        credentials: {
          accessKeyId: AWS_ACCESS_KEY_ID,
          secretAccessKey: AWS_SECRET_ACCESS_KEY,
          sessionToken: AWS_SESSION_TOKEN,
        },
        sha256: Sha256,
      });
    }
  });

  async function headers(url: URL, jwt: string, sign = true) {
    const request = new HttpRequest({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port ? Number(url.port) : undefined,
      method: "GET",
      path: url.pathname,
      headers: { host: url.host, "x-api-key": jwt },
    });
    return sign && signer
      ? (await signer.sign(request)).headers
      : request.headers;
  }

  test("should accept a valid JWT", async ({ request }) => {
    const response = await request.get(baseUrl.toString(), {
      headers: await headers(baseUrl, token),
    });
    expect(response.status()).toBe(200);
  });

  test("should reject an unsigned request with valid JWT", async ({
    request,
  }) => {
    test.skip(
      process.env.JWT_TEST_LOCAL === "true",
      "MiniStack does not verify request signatures"
    );
    const response = await request.get(baseUrl.toString(), {
      headers: await headers(baseUrl, token, false),
    });
    expect(response.status()).toBe(403);
  });

  test("should reject a request for the wrong state", async ({ request }) => {
    const response = await request.get(otherStateUrl.toString(), {
      headers: await headers(otherStateUrl, token),
    });
    expect(response.status()).toBe(403);
  });

  test("should reject a request with an unsigned JWT", async ({ request }) => {
    const payload = token.split(".")[1];
    const unsignedJwt = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${payload}.`;
    const response = await request.get(baseUrl.toString(), {
      headers: await headers(baseUrl, unsignedJwt),
    });
    expect(response.status()).toBe(401);
  });

  test("should be able to rebuild a valid JWT", async ({ request }) => {
    const parts = token.split(".");
    expect(parts).toHaveLength(3);
    const claims = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    );
    const rebuiltPayload = Buffer.from(JSON.stringify(claims)).toString(
      "base64url"
    );
    expect(
      rebuiltPayload,
      "Rebuilding the payload must preserve its signature"
    ).toBe(parts[1]);
    parts[1] = rebuiltPayload;
    const response = await request.get(baseUrl.toString(), {
      headers: await headers(baseUrl, parts.join(".")),
    });
    expect(response.status()).toBe(200);
  });

  test("should reject a request with tampered JWT", async ({ request }) => {
    const parts = token.split(".");
    expect(parts).toHaveLength(3);
    const claims = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    );
    claims["custom:ismemberof"] =
      `${claims["custom:ismemberof"] ?? ""},CHIP_P_USER_GROUP_ADMIN`;
    parts[1] = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const response = await request.get(baseUrl.toString(), {
      headers: await headers(baseUrl, parts.join(".")),
    });
    expect(response.status()).toBe(401);
  });
});
