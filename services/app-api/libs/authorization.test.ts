import { createSign, generateKeyPairSync, KeyObject } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { APIGatewayProxyEvent } from "../shared/types.ts";
import { getUserDetailsFromEvent } from "./authorization.ts";
import handler from "./handler-lib.ts";
import { StatusCodes } from "./response-lib.ts";

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));
vi.mock("aws-jwt-verify/https", () => ({
  SimpleFetcher: class {
    fetch = mockFetch;
  },
}));

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "test-key",
  alg: "RS256",
  use: "sig",
};
const jwks = new TextEncoder().encode(JSON.stringify({ keys: [jwk] }));

const claims = {
  sub: "mock-sub",
  iss: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool",
  aud: "test-client",
  token_use: "id",
  exp: Math.floor(Date.now() / 1000) + 3600,
  email: "stateuser@example.com",
  given_name: "Cheryl",
  family_name: "O'Lorry",
  identities: [{ userId: "COLO" }],
  "custom:ismemberof": "CHIP_P_USER_GROUP",
};

function signToken(payload: object, key: KeyObject = keys.privateKey) {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", kid: "test-key" })
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const data = `${header}.${body}`;
  const signature = createSign("RSA-SHA256")
    .update(data)
    .sign(key)
    .toString("base64url");
  return `${data}.${signature}`;
}

function event(token: string): APIGatewayProxyEvent {
  return {
    body: null,
    path: "/determineCurrentUser",
    headers: { "x-api-key": token },
    pathParameters: null,
    queryStringParameters: null,
    requestContext: {
      identity: {
        cognitoAuthenticationProvider: "provider:CognitoSignIn:mock-sub",
      },
    },
  };
}

beforeAll(() => {
  process.env.COGNITO_USER_POOL_ID = "us-east-1_TestPool";
  process.env.COGNITO_USER_POOL_CLIENT_ID = "test-client";
  mockFetch.mockResolvedValue(jwks.buffer);
});

afterEach(() => {
  delete process.env.COGNITO_LOCAL_ENDPOINT;
  vi.unstubAllGlobals();
});

describe("Cognito JWT verification", () => {
  it("verifies and maps a valid identity token", async () => {
    const user = await getUserDetailsFromEvent(event(signToken(claims)));
    expect(user).toEqual({
      email: claims.email,
      firstName: claims.given_name,
      lastName: claims.family_name,
      role: "state",
      username: "COLO",
      usernameSub: claims.sub,
    });
  });

  it.each([
    ["issuer", { iss: "https://example.com/other" }],
    [
      "alternate Cognito issuer",
      {
        iss: "https://issuer-cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool",
      },
    ],
    ["client ID", { aud: "other-client" }],
    ["token use", { token_use: "access" }],
    ["expired token", { exp: 1 }],
    ["missing expiration", { exp: undefined }],
    ["missing subject", { sub: undefined }],
    ["invalid subject type", { sub: 123 }],
    ["different subject", { sub: "other-sub" }],
    ["missing membership", { "custom:ismemberof": undefined }],
  ])("rejects an invalid %s", async (_name, overrides) => {
    await expect(
      getUserDetailsFromEvent(event(signToken({ ...claims, ...overrides })))
    ).rejects.toThrow();
  });

  it("rejects a token signed by a different key", async () => {
    await expect(
      getUserDetailsFromEvent(event(signToken(claims, otherKeys.privateKey)))
    ).rejects.toThrow();
  });

  it("rejects an unsigned token", async () => {
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
      "base64url"
    );
    await expect(
      getUserDetailsFromEvent(event(`${header}.${body}.`))
    ).rejects.toThrow();
  });

  it("rejects a tampered token", async () => {
    const [header, , signature] = signToken(claims).split(".");
    const altered = Buffer.from(
      JSON.stringify({ ...claims, sub: "other-sub" })
    ).toString("base64url");
    await expect(
      getUserDetailsFromEvent(event(`${header}.${altered}.${signature}`))
    ).rejects.toThrow();
  });

  it("requires a matching IAM caller identity in AWS", async () => {
    const missingIdentity = {
      ...event(signToken(claims)),
      requestContext: undefined,
    };
    await expect(getUserDetailsFromEvent(missingIdentity)).rejects.toThrow(
      "caller identity"
    );
  });

  it.each([
    ["CHIP_D_USER_GROUP_ADMIN", "admin"],
    ["CHIP_V_USER_GROUP_ADMIN", "admin"],
    ["CHIP_P_USER_GROUP_ADMIN", "admin"],
    ["CHIP_D_USER_GROUP", "state"],
    ["CHIP_V_USER_GROUP", "state"],
    ["CHIP_P_USER_GROUP", "state"],
  ])("maps membership %s to %s", async (membership, role) => {
    const result = await getUserDetailsFromEvent(
      event(
        signToken({
          ...claims,
          "custom:ismemberof": `other,${membership}`,
        })
      )
    );
    expect(result.role).toBe(role);
  });

  it("rejects an unrecognized membership", async () => {
    await expect(
      getUserDetailsFromEvent(
        event(
          signToken({
            ...claims,
            "custom:ismemberof": "unrecognized",
          })
        )
      )
    ).rejects.toThrow("Job Code");
  });

  it("rejects a forged token before the handler runs", async () => {
    const lambda = vi.fn();
    const apiHandler = handler(() => ({}), lambda);
    const response = await apiHandler(
      event(signToken(claims, otherKeys.privateKey))
    );
    expect(response.statusCode).toBe(StatusCodes.Unauthenticated);
    expect(lambda).not.toHaveBeenCalled();
  });

  it("rejects a request with tampered membership before the handler runs", async () => {
    const [header, , signature] = signToken(claims).split(".");
    const payload = Buffer.from(
      JSON.stringify({
        ...claims,
        "custom:ismemberof": `${claims["custom:ismemberof"]},CHIP_P_USER_GROUP_ADMIN`,
      })
    ).toString("base64url");
    const lambda = vi.fn().mockResolvedValue({ statusCode: StatusCodes.Ok });
    const apiHandler = handler(() => ({}), lambda);
    const response = await apiHandler(
      event(`${header}.${payload}.${signature}`)
    );
    expect(response.statusCode).toBe(StatusCodes.Unauthenticated);
    expect(lambda).not.toHaveBeenCalled();
  });

  it("passes a verified identity to the current-user handler", async () => {
    const lambda = vi.fn().mockResolvedValue({ statusCode: StatusCodes.Ok });
    const apiHandler = handler(() => ({}), lambda);
    const response = await apiHandler(event(signToken(claims)));
    expect(response.statusCode).toBe(StatusCodes.Ok);
    expect(lambda).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({
          usernameSub: claims.sub,
          role: "state",
        }),
      })
    );
  });

  it("fetches MiniStack keys and still verifies signatures locally", async () => {
    vi.resetModules();
    process.env.COGNITO_LOCAL_ENDPOINT = "http://127.0.0.1:4566";
    const localFetch = vi.fn().mockResolvedValue(new Response(jwks));
    vi.stubGlobal("fetch", localFetch);
    const localAuth = await import("./authorization.ts");
    const localEvent = {
      ...event(signToken(claims)),
      requestContext: undefined,
    };
    await expect(
      localAuth.getUserDetailsFromEvent(localEvent)
    ).resolves.toMatchObject({ usernameSub: "mock-sub" });
    expect(localFetch.mock.calls[0][0].toString()).toBe(
      "http://127.0.0.1:4566/us-east-1_TestPool/.well-known/jwks.json"
    );
    await expect(
      localAuth.getUserDetailsFromEvent({
        ...localEvent,
        headers: { "x-api-key": signToken(claims, otherKeys.privateKey) },
      })
    ).rejects.toThrow();
  });
});
