import { expect, test } from "@playwright/test";
import {
  buildContext,
  Context,
  createSignedRequest,
  makeRequestThroughPlaywright,
} from "../utils/networkUtils";

/*
 * Every request sent from the frontend to the backend has two signatures.
 * One is the signature on the Cognito JWT, which is in the x-api-key header.
 * The JWT contains information like the user's role and state,
 * which we use for permission checks.
 *
 * The other is a signature on the request itself,
 * contained in the x-amz-date, x-amz-content-sha256, and authorization headers.
 * This is checked by the API Gateway.
 * It ensures that only logged-in users can call our API.
 *
 * The only proper way to test this security system is end-to-end;
 * it does no good to unit test the role checks of a single endpoint,
 * if that endpoint can be called with forged JWTs from arbitrary (non-)users.
 *
 * That's why these tests attempt a bunch of security bypasses,
 * and confirm that they all fail at some point between this end and that end.
 * But there are some details of JWT verification that we can't test from here,
 * so we supplement these tests with services/app-api/utils/jwt.test.ts
 */

test.describe("API Gateway", () => {
  let context: Context;
  let baseRequest: Request;

  test.beforeEach(async ({ baseURL }) => {
    context = await buildContext(baseURL, "playwright/.auth/stateUser.json");
    const API_URL = context.environment.API_URL;
    const userState = "AL";
    baseRequest = new Request(`${API_URL}/forms/${userState}/2021/1`, {
      headers: { "x-api-key": context.jwt },
    });
  });

  test("should accept a valid JWT", async () => {
    // This test confirms that the process works, so we know the other tests are valid
    const signedRequest = await createSignedRequest(context, baseRequest);
    const response = await makeRequestThroughPlaywright(signedRequest);
    expect(response.status).toBe(200);
  });

  test("should reject an unsigned request with valid JWT", async () => {
    // This tests the behavior of the API Gateway
    test.skip(
      baseRequest.url.includes("localhost"),
      "Requests are not signed locally"
    );
    const response = await makeRequestThroughPlaywright(baseRequest);
    expect(response.status).toBe(403);
  });

  test("should reject a request with an unsigned JWT", async () => {
    // This tests the behavior of our JWT verifier in api/utils/authentication.ts
    const signedJwt = baseRequest.headers.get("x-api-key")!;
    const unsignedJwt = `eyJhbGciOiJub25lIn0.${signedJwt.split(".")[1]}.`;
    baseRequest.headers.set("x-api-key", unsignedJwt);

    const signedRequest = await createSignedRequest(context, baseRequest);
    const response = await makeRequestThroughPlaywright(signedRequest);
    expect(response.status).toBe(401);
  });

  test("should be able to rebuild a valid JWT", async () => {
    // This test confirms that we can parse + rebuild the JWT, validating the next test
    const signedJwt = baseRequest.headers.get("x-api-key")!;
    const [validHead, validPayload, validSignature] = signedJwt.split(".");
    const claims = JSON.parse(atob(validPayload));

    // Here is where we COULD mess with the claims. And will, in the next test.

    let json = baseRequest.url.includes("localhost")
      ? // Our local JWTs include more whitespace than default JSON.stringify
        JSON.stringify(claims, null, " ")
          .replaceAll("\n", "")
          .replace(/^\{ /, "{")
      : JSON.stringify(claims);

    const rebuiltPayload = btoa(json).replace(/=+$/, "");
    const rebuiltJwt = [validHead, rebuiltPayload, validSignature].join(".");
    baseRequest.headers.set("x-api-key", rebuiltJwt);

    const signedRequest = await createSignedRequest(context, baseRequest);
    const response = await makeRequestThroughPlaywright(signedRequest);
    expect(response.status).toBe(200);
  });

  test("should reject a request with tampered JWT", async () => {
    // This tests the behavior of our JWT verifier in api/utils/authentication.ts
    const signedJwt = baseRequest.headers.get("x-api-key")!;
    const [validHead, validPayload, validSignature] = signedJwt.split(".");
    const claims = JSON.parse(atob(validPayload));

    // Changing the payload means the JWT signature will no longer match
    claims["custom:cms_role"] = "ADMIN, I PROMISE";

    let json = baseRequest.url.includes("localhost")
      ? // Our local JWTs include more whitespace than default JSON.stringify
        JSON.stringify(claims, null, " ")
          .replaceAll("\n", "")
          .replace(/^\{ /, "{")
      : JSON.stringify(claims);

    const rebuiltPayload = btoa(json).replace(/=+$/, "");
    const rebuiltJwt = [validHead, rebuiltPayload, validSignature].join(".");
    baseRequest.headers.set("x-api-key", rebuiltJwt);

    const signedRequest = await createSignedRequest(context, baseRequest);
    const response = await makeRequestThroughPlaywright(signedRequest);
    expect(response.status).toBe(401); // 401 comes from authentication
  });
});
