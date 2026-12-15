import { expect, test } from "@playwright/test";
import { stateUserAuthPath } from "../utils/consts";
import {
  buildContext,
  buildSignedHeaders,
  type Context,
} from "../utils/networkUtils";

test.describe("API Gateway", () => {
  test.describe.configure({ mode: "default" });

  let context: Context;

  test.beforeAll(async ({ request }) => {
    context = await buildContext(
      request,
      process.env.BASE_URL ?? "http://localhost:3000",
      stateUserAuthPath
    );
  });

  test("should accept a valid JWT", async ({ request }) => {
    const response = await request.get(context.userStateFormUrl.toString(), {
      headers: await buildSignedHeaders(context, context.userStateFormUrl),
    });
    await expect(response).toBeOK();
    expect(response.status()).toBe(200);
  });

  test("should reject an unsigned request with valid JWT", async ({
    request,
  }) => {
    test.skip(context.isLocal, "MiniStack does not verify request signatures");
    const response = await request.get(context.userStateFormUrl.toString(), {
      headers: await buildSignedHeaders(
        context,
        context.userStateFormUrl,
        context.token,
        false
      ),
    });
    expect(response.status()).toBe(403);
  });

  test("should reject a request for the wrong state", async ({ request }) => {
    const response = await request.get(context.otherStateFormUrl.toString(), {
      headers: await buildSignedHeaders(context, context.otherStateFormUrl),
    });
    expect(response.status()).toBe(403);
  });

  test("should reject a request with an unsigned JWT", async ({ request }) => {
    const payload = context.token.split(".")[1];
    const unsignedJwt = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${payload}.`;
    const response = await request.get(context.userStateFormUrl.toString(), {
      headers: await buildSignedHeaders(
        context,
        context.userStateFormUrl,
        unsignedJwt
      ),
    });
    expect(response.status()).toBe(401);
  });

  test("should be able to rebuild a valid JWT", async ({ request }) => {
    const parts = context.token.split(".");
    expect(parts).toHaveLength(3);
    // Preserve JSON whitespace because the signature covers the exact bytes.
    const payload = Buffer.from(parts[1], "base64url").toString("utf8");
    const rebuiltPayload = Buffer.from(payload).toString("base64url");
    expect(
      rebuiltPayload,
      "Rebuilding the payload must preserve its signature"
    ).toBe(parts[1]);
    parts[1] = rebuiltPayload;
    const response = await request.get(context.userStateFormUrl.toString(), {
      headers: await buildSignedHeaders(
        context,
        context.userStateFormUrl,
        parts.join(".")
      ),
    });
    await expect(response).toBeOK();
    expect(response.status()).toBe(200);
  });

  test("should reject a request with tampered JWT", async ({ request }) => {
    const parts = context.token.split(".");
    expect(parts).toHaveLength(3);
    const claims = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    );
    claims["custom:ismemberof"] =
      `${claims["custom:ismemberof"] ?? ""},CHIP_P_USER_GROUP_ADMIN`;
    parts[1] = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const response = await request.get(context.userStateFormUrl.toString(), {
      headers: await buildSignedHeaders(
        context,
        context.userStateFormUrl,
        parts.join(".")
      ),
    });
    expect(response.status()).toBe(401);
  });
});
