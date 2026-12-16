import { APIGatewayProxyEvent, CmsUser } from "../shared/types.ts";
import { logger } from "./debug-lib.ts";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { SimpleJwksCache } from "aws-jwt-verify/jwk";
import { SimpleFetcher } from "aws-jwt-verify/https";

export type CmsAmplifyToken = {
  sub: string;
  email: string | undefined;
  given_name: string | undefined;
  family_name: string | undefined;
  "custom:ismemberof": string | undefined;
  identities?: { userId: string | undefined }[];
};

export async function getUserDetailsFromEvent(event: APIGatewayProxyEvent) {
  const token = await verifyAndParseToken(event);
  logger.debug(`Requesting user has sub '${token.sub}'`);
  const role = mapMembershipToRole(token["custom:ismemberof"] as string);

  return {
    email: (token.email as string) ?? "[email not in token]",
    firstName: (token.given_name as string) ?? "",
    lastName: (token.family_name as string) ?? "",
    role,
    username: (token.identities?.[0]?.userId || token.email) as string,
    usernameSub: token.sub,
  } satisfies CmsUser;
}

/** Verify the signature on the JWT */
const verifyAndParseToken = async (event: APIGatewayProxyEvent) => {
  const isLocalStack =
    process.env.AWS_ENDPOINT_URL?.startsWith("http://127.0.0.1");
  const callerSub =
    event.requestContext?.identity?.cognitoAuthenticationProvider?.split(
      ":CognitoSignIn:"
    )[1] as string | undefined;
  if (!isLocalStack && !callerSub) {
    // We skip the sub check in localstack mode, but must run it in production.
    throw new Error("Missing required request context!");
  }

  const userPoolId = process.env.COGNITO_USER_POOL_ID!;
  const clientId = process.env.COGNITO_USER_POOL_CLIENT_ID!;
  if (!userPoolId || !clientId) {
    throw new Error("Missing required Cognito environment variables!");
  }
  const verifier = CognitoJwtVerifier.create(
    { userPoolId, tokenUse: "id", clientId },
    {
      jwksCache: new SimpleJwksCache({
        fetcher: new SimpleFetcher({
          defaultRequestOptions: { responseTimeout: 1500 },
        }),
      }),
    }
  );

  const payload = await verifier.verify(event.headers?.["x-api-key"]!);

  // TODO, is this check necessary? What kind of attack does it mitigate?
  const expectedIssuer = `https://cognito-idp.us-east-1.amazonaws.com/${userPoolId}`;
  if (payload.iss !== expectedIssuer) {
    throw new Error("Unexpected issuer in auth token!");
  }

  // TODO, is this check necessary? What kind of attack does it mitigate?
  if (callerSub && payload.sub !== callerSub) {
    throw new Error("Unexpected sub in auth token!");
  }

  return payload;
};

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
