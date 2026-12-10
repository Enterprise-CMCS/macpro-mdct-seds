import { CognitoJwtVerifier } from "aws-jwt-verify";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { SimpleJwksCache } from "aws-jwt-verify/jwk";
import { APIGatewayProxyEvent, CmsUser } from "../shared/types.ts";
import { logger } from "./debug-lib.ts";

export type CmsAmplifyToken = {
  sub: string;
  email: string | undefined;
  given_name: string | undefined;
  family_name: string | undefined;
  "custom:ismemberof": string | undefined;
  identities?: { userId: string | undefined }[];
};

const createVerifier = (userPoolId: string, clientId: string) => {
  const localEndpoint = process.env.COGNITO_LOCAL_ENDPOINT;
  const fetcher = localEndpoint
    ? {
        async fetch() {
          const url = new URL(
            `/${userPoolId}/.well-known/jwks.json`,
            localEndpoint
          );
          const response = await fetch(url, {
            signal: AbortSignal.timeout(1500),
          });
          if (!response.ok) {
            throw new Error(
              `Failed to fetch local Cognito keys: ${response.status}`
            );
          }
          return response.arrayBuffer();
        },
      }
    : new SimpleFetcher({ defaultRequestOptions: { responseTimeout: 1500 } });

  return CognitoJwtVerifier.create(
    { userPoolId, clientId, tokenUse: "id" },
    { jwksCache: new SimpleJwksCache({ fetcher }) }
  );
};

export async function getUserDetailsFromEvent(
  event: APIGatewayProxyEvent
): Promise<CmsUser> {
  const apiKey = event?.headers?.["x-api-key"];
  if (!apiKey) throw new Error("Missing authentication token");

  const userPoolId = process.env.COGNITO_USER_POOL_ID;
  const clientId = process.env.COGNITO_USER_POOL_CLIENT_ID;
  if (!userPoolId || !clientId) {
    throw new Error("Missing Cognito user pool configuration");
  }

  const callerSub =
    event.requestContext?.identity?.cognitoAuthenticationProvider?.split(
      ":CognitoSignIn:"
    )[1];
  if (!process.env.COGNITO_LOCAL_ENDPOINT && !callerSub) {
    throw new Error("Missing Cognito caller identity");
  }

  const verifier = createVerifier(userPoolId, clientId);
  const token = await verifier.verify(apiKey);
  if (
    token.iss !== `https://cognito-idp.us-east-1.amazonaws.com/${userPoolId}`
  ) {
    throw new Error("Unexpected issuer in auth token");
  }
  if (
    typeof token.sub !== "string" ||
    !token.sub ||
    typeof token.exp !== "number" ||
    !Number.isFinite(token.exp)
  ) {
    throw new Error("Token must contain a subject and expiration");
  }
  if (callerSub && token.sub !== callerSub) {
    throw new Error("Token subject does not match Cognito caller");
  }

  logger.debug(`Requesting user has sub '${token.sub}'`);
  const membership = token["custom:ismemberof"];
  if (typeof membership !== "string") {
    throw new TypeError("Token is missing the CHIP user group");
  }
  const role = mapMembershipToRole(membership);
  const identities = token.identities;
  const identity = Array.isArray(identities) ? identities[0] : undefined;
  const userId =
    identity && typeof identity.userId === "string"
      ? identity.userId
      : undefined;
  const email = typeof token.email === "string" ? token.email : undefined;

  return {
    email: email ?? "[email not in token]",
    firstName: typeof token.given_name === "string" ? token.given_name : "",
    lastName: typeof token.family_name === "string" ? token.family_name : "",
    role,
    username: userId || email,
    usernameSub: token.sub,
  };
}

/**
 * Translate EUA job codes to a probable SEDS user role.
 *
 * SEDS admins can change users' roles, but that won't change their job codes.
 * The AuthUser table in the SEDS DB stores the actual, definite role.
 *
 * Note: that manual process is the only way to get a user with role:"business".
 */
function mapMembershipToRole(membership: string) {
  if (
    membership.includes("CHIP_D_USER_GROUP_ADMIN") ||
    membership.includes("CHIP_V_USER_GROUP_ADMIN") ||
    membership.includes("CHIP_P_USER_GROUP_ADMIN")
  ) {
    return "admin";
  }

  if (
    membership.includes("CHIP_D_USER_GROUP") ||
    membership.includes("CHIP_V_USER_GROUP") ||
    membership.includes("CHIP_P_USER_GROUP")
  ) {
    return "state";
  }

  throw new Error(
    "No assigned CHIP user group found on identity. User probably needs to request a Job Code"
  );
}
