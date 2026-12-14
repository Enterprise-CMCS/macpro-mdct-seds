import { Sha256 } from "@aws-crypto/sha256-js";
import { expect, test } from "@playwright/test";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";

async function buildSignedHeaders(
  url: URL,
  jwt: string,
  signer?: SignatureV4,
  sign = true
) {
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

test.describe("API Gateway", () => {
  test.describe.configure({ mode: "default" });
  test.skip(
    process.env.JWT_TEST_ENABLED !== "true",
    "Set JWT_TEST_ENABLED=true and provide the test credentials"
  );

  let token: string;
  let baseUrl: URL;
  let otherStateUrl: URL;
  let signer: SignatureV4 | undefined;

  test.beforeAll(async ({ request }) => {
    token = process.env.JWT_TEST_TOKEN ?? "";
    const state = process.env.JWT_TEST_STATE;
    if (!token || !state) {
      throw new Error("JWT_TEST_TOKEN and JWT_TEST_STATE are required");
    }

    const configResponse = await request.get("/env-config.js");
    await expect(configResponse).toBeOK();
    const apiUrlValue = (await configResponse.text()).match(
      /(?:^|\n)\s*(?:"API_URL"|API_URL)\s*:\s*("(?:\\.|[^"\\])*")/
    )?.[1];
    if (!apiUrlValue)
      throw new Error("API_URL is missing from the application configuration");
    const apiUrl: string = JSON.parse(apiUrlValue);
    if (!apiUrl)
      throw new Error("API_URL is missing from the application configuration");

    const otherState = state === "TX" ? "CO" : "TX";
    baseUrl = new URL(
      `${apiUrl.replace(/\/$/, "")}/forms/${state}/2026/1`,
      configResponse.url()
    );
    otherStateUrl = new URL(
      `${apiUrl.replace(/\/$/, "")}/forms/${otherState}/2026/1`,
      configResponse.url()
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

  test("should accept a valid JWT", async ({ request }) => {
    const response = await request.get(baseUrl.toString(), {
      headers: await buildSignedHeaders(baseUrl, token, signer),
    });
    await expect(response).toBeOK();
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
      headers: await buildSignedHeaders(baseUrl, token, signer, false),
    });
    expect(response.status()).toBe(403);
  });

  test("should reject a request for the wrong state", async ({ request }) => {
    const response = await request.get(otherStateUrl.toString(), {
      headers: await buildSignedHeaders(otherStateUrl, token, signer),
    });
    expect(response.status()).toBe(403);
  });

  test("should reject a request with an unsigned JWT", async ({ request }) => {
    const payload = token.split(".")[1];
    const unsignedJwt = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${payload}.`;
    const response = await request.get(baseUrl.toString(), {
      headers: await buildSignedHeaders(baseUrl, unsignedJwt, signer),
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
      headers: await buildSignedHeaders(baseUrl, parts.join("."), signer),
    });
    await expect(response).toBeOK();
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
      headers: await buildSignedHeaders(baseUrl, parts.join("."), signer),
    });
    expect(response.status()).toBe(401);
  });
});
