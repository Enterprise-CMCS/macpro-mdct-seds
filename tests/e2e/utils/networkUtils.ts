import { Sha256 } from "@aws-crypto/sha256-js";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";
import { readFileSync } from "node:fs";
import type { APIRequestContext } from "@playwright/test";

type Environment = {
  API_URL: string;
  API_REGION: string;
  COGNITO_REGION: string;
  COGNITO_IDENTITY_POOL_ID: string;
  COGNITO_USER_POOL_ID: string;
};

type Credentials = {
  AccessKeyId: string;
  SecretKey: string;
  SessionToken: string;
  Expiration: number;
};

export type Context = {
  token: string;
  state: string;
  environment: Environment;
  isLocal: boolean;
  userStateFormUrl: URL;
  otherStateFormUrl: URL;
  signer?: SignatureV4;
};

type StorageState = {
  origins: { localStorage: { name: string; value: string }[] }[];
};

type CognitoIdentityResponse = { IdentityId: string };
type CognitoCredentialsResponse = { Credentials: Credentials };

export async function buildContext(
  request: APIRequestContext,
  baseUrl: string,
  authFilePath: string
): Promise<Context> {
  const configResponse = await request.get(
    new URL("/env-config.js", baseUrl).toString()
  );
  if (!configResponse.ok()) {
    throw new Error(
      `Could not load application configuration: ${configResponse.status()}`
    );
  }
  const configText = await configResponse.text();
  const values = Object.fromEntries(
    [...configText.matchAll(/^\s*(\w+):\s*("(?:\\.|[^"\\])*"),?\s*$/gm)].map(
      ([, key, value]) => [key, JSON.parse(value)]
    )
  );
  const required = (key: keyof Environment) => {
    const value = values[key];
    if (typeof value !== "string" || !value) {
      throw new Error(`${key} is missing from the application configuration`);
    }
    return value;
  };
  const environment: Environment = {
    API_URL: required("API_URL"),
    API_REGION: required("API_REGION"),
    COGNITO_REGION: required("COGNITO_REGION"),
    COGNITO_IDENTITY_POOL_ID: values.COGNITO_IDENTITY_POOL_ID ?? "",
    COGNITO_USER_POOL_ID: required("COGNITO_USER_POOL_ID"),
  };
  const apiHostname = new URL(environment.API_URL).hostname.toLowerCase();
  const normalizedHostname = apiHostname.replaceAll(/^\[|\]$/g, "");
  const isLocal =
    normalizedHostname === "localhost" ||
    normalizedHostname.endsWith(".localhost") ||
    normalizedHostname === "0.0.0.0" ||
    normalizedHostname === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(normalizedHostname);

  const storage = JSON.parse(
    readFileSync(authFilePath, { encoding: "utf8" })
  ) as StorageState;
  const localStorage = storage.origins.flatMap((origin) => origin.localStorage);
  const token = localStorage.find((item) =>
    item.name.endsWith(".idToken")
  )?.value;
  const state = localStorage.find(
    (item) => item.name === "sedsJwtTestState"
  )?.value;
  if (!token || !state) {
    throw new Error("The state user's ID token or assigned state is missing");
  }
  const otherState = state === "TX" ? "CO" : "TX";
  const apiBaseUrl = environment.API_URL.replace(/\/$/, "");
  const configUrl = configResponse.url();
  const userStateFormUrl = new URL(
    `${apiBaseUrl}/forms/${state}/2026/1`,
    configUrl
  );
  const otherStateFormUrl = new URL(
    `${apiBaseUrl}/forms/${otherState}/2026/1`,
    configUrl
  );

  let signer: SignatureV4 | undefined;
  if (!isLocal) {
    const credentials = await fetchCredentials(request, environment, token);
    signer = new SignatureV4({
      service: "execute-api",
      region: environment.API_REGION,
      credentials: {
        accessKeyId: credentials.AccessKeyId,
        secretAccessKey: credentials.SecretKey,
        sessionToken: credentials.SessionToken,
      },
      sha256: Sha256,
    });
  }

  return {
    token,
    state,
    environment,
    isLocal,
    userStateFormUrl,
    otherStateFormUrl,
    signer,
  };
}

export async function buildSignedHeaders(
  context: Context,
  url: URL,
  jwt = context.token,
  sign = true
) {
  const httpRequest = new HttpRequest({
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port ? Number(url.port) : undefined,
    method: "GET",
    path: url.pathname + url.search,
    headers: { host: url.host, "x-api-key": jwt },
  });
  return sign && context.signer
    ? (await context.signer.sign(httpRequest)).headers
    : httpRequest.headers;
}

async function fetchCredentials(
  request: APIRequestContext,
  environment: Environment,
  token: string
): Promise<Credentials> {
  if (!environment.COGNITO_IDENTITY_POOL_ID) {
    throw new Error(
      "COGNITO_IDENTITY_POOL_ID is missing from the application configuration"
    );
  }
  const { COGNITO_REGION: region, COGNITO_USER_POOL_ID: userPoolId } =
    environment;
  const endpoint = `https://cognito-identity.${region}.amazonaws.com/`;
  const loginKey = `cognito-idp.${region}.amazonaws.com/${userPoolId}`;

  async function queryCognito<T>(
    target: string,
    fields: Record<string, string>
  ): Promise<T> {
    const response = await request.post(endpoint, {
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": `AWSCognitoIdentityService.${target}`,
      },
      data: { Logins: { [loginKey]: token }, ...fields },
    });
    if (!response.ok()) {
      throw new Error(
        `Cognito ${target} request failed: ${response.status()} ${await response.text()}`
      );
    }
    return (await response.json()) as T;
  }

  const identity = await queryCognito<CognitoIdentityResponse>("GetId", {
    IdentityPoolId: environment.COGNITO_IDENTITY_POOL_ID,
  });
  const result = await queryCognito<CognitoCredentialsResponse>(
    "GetCredentialsForIdentity",
    { IdentityId: identity.IdentityId }
  );
  return result.Credentials;
}
