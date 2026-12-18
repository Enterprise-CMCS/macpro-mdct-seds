import { vi } from "vitest";
import { createSign, generateKeyPairSync, KeyObject } from "node:crypto";
import { APIGatewayProxyEvent } from "./shared/types.ts";

process.env.STAGE = "local";

process.env.AuthUserTable = "local-auth-user";
process.env.FormAnswersTable = "local-form-answers";
process.env.FormQuestionsTable = "local-form-questions";
process.env.FormTemplatesTable = "local-form-templates";
process.env.StateFormsTable = "local-state-forms";

process.env.brokerString = "broker1,broker2";
process.env.KAFKA_CLIENT_ID = "seds-local";

process.env.COGNITO_USER_POOL_ID = "us-east-1_mockPool";
process.env.COGNITO_USER_POOL_CLIENT_ID = "mock-client-id";

const { mockGetJwk } = vi.hoisted(() => ({ mockGetJwk: vi.fn() }));
const actualKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
mockGetJwk.mockResolvedValue(actualKeys.publicKey.export({ format: "jwk" }));

vi.mock("aws-jwt-verify/jwk", async (importOriginal) => ({
  ...(await importOriginal()),
  SimpleJwksCache: vi.fn(
    // @ts-ignore I don't know why TS is complaining here; the test works.
    class {
      getJwk = mockGetJwk;
    }
  ),
}));

export function encodeJwt(
  claims: object,
  key: KeyObject = actualKeys.privateKey
) {
  const head = btoa(JSON.stringify({ alg: "RS256" })).replaceAll("=", "");
  const payload = btoa(JSON.stringify(claims)).replaceAll("=", "");
  const signer = createSign("RSA-SHA256");
  const data = [head, payload].join(".");
  const signature = signer.update(data).sign(key).toString("base64url");
  return [head, payload, signature].join(".");
}

export const mockToken = {
  email: "stateuserCO@test.com",
  given_name: "Cheryl",
  family_name: "O'Lorry'",
  sub: "0000-1111-2222-3333",
  identities: [{ userId: "COLO" }],
  "custom:ismemberof": "CHIP_P_USER_GROUP",
  iss: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_mockPool",
  token_use: "id",
  aud: "mock-client-id",
};

export const mockEvent = {
  headers: {
    "x-api-key": encodeJwt(mockToken, actualKeys.privateKey),
  } as Record<string, string | undefined>,
  requestContext: {
    identity: {
      cognitoAuthenticationProvider: "foo:CognitoSignIn:0000-1111-2222-3333",
    },
  },
} as APIGatewayProxyEvent;
