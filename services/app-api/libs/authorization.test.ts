import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeJwt, mockEvent, mockToken } from "../setupTests.ts";
import { getUserDetailsFromEvent } from "./authorization.ts";
import { generateKeyPairSync } from "node:crypto";

describe("authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getUserDetailsFromEvent", () => {
    it("should build a user object from values in the token", async () => {
      const result = await getUserDetailsFromEvent(mockEvent);

      expect(result).toEqual({
        email: "stateuserCO@test.com",
        firstName: "Cheryl",
        lastName: "O'Lorry'",
        role: "state",
        username: "COLO",
        usernameSub: "0000-1111-2222-3333",
      });
    });

    it("should reject events with tampered JWTs", async () => {
      const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const event = structuredClone(mockEvent);
      event.headers["x-api-key"] = encodeJwt(mockToken, otherKeys.privateKey);
      expect(getUserDetailsFromEvent(event)).rejects.toThrow(
        "Invalid signature"
      );
    });

    it("should reject events without required context", async () => {
      const event = {
        ...mockEvent,
        requestContext: undefined,
      };
      expect(getUserDetailsFromEvent(event)).rejects.toThrow("request context");
    });

    it("should reject events without required context", async () => {
      const originalPool = process.env.COGNITO_USER_POOL_ID;
      const originalClient = process.env.COGNITO_USER_POOL_CLIENT_ID;
      try {
        delete process.env.COGNITO_USER_POOL_ID;
        delete process.env.COGNITO_USER_POOL_CLIENT_ID;
        expect(getUserDetailsFromEvent(mockEvent)).rejects.toThrow(
          "environment variables"
        );
      } finally {
        process.env.COGNITO_USER_POOL_ID = originalPool;
        process.env.COGNITO_USER_POOL_CLIENT_ID = originalClient;
      }
    });

    it("should reject events with incorrect issuer", async () => {
      const event = structuredClone(mockEvent);
      event.headers["x-api-key"] = encodeJwt({
        ...mockToken,
        iss: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_badPool",
      });
      expect(getUserDetailsFromEvent(event)).rejects.toThrow("issuer");
    });

    it("should reject events with incorrect sub", async () => {
      const event = structuredClone(mockEvent);
      event.headers["x-api-key"] = encodeJwt({
        ...mockToken,
        sub: "bad sub",
      });
      expect(getUserDetailsFromEvent(event)).rejects.toThrow("sub");
    });

    it("should map job codes to user roles correctly", async () => {
      const expectMembershipToHaveRole = async (
        membership: string,
        role: string
      ) => {
        const event = structuredClone(mockEvent);
        event.headers["x-api-key"] = encodeJwt({
          ...mockToken,
          "custom:ismemberof": membership,
        });
        const result = await getUserDetailsFromEvent(event);
        expect(result.role).toBe(role);
      };

      expectMembershipToHaveRole("CHIP_D_USER_GROUP_ADMIN", "admin");
      expectMembershipToHaveRole("CHIP_V_USER_GROUP_ADMIN", "admin");
      expectMembershipToHaveRole("CHIP_P_USER_GROUP_ADMIN", "admin");
      expectMembershipToHaveRole("CHIP_D_USER_GROUP", "state");
      expectMembershipToHaveRole("CHIP_V_USER_GROUP", "state");
      expectMembershipToHaveRole("CHIP_P_USER_GROUP", "state");

      // The membership attribute often contains multiple job codes
      expectMembershipToHaveRole("foo,CHIP_P_USER_GROUP_ADMIN,bar", "admin");
      expectMembershipToHaveRole("foo,CHIP_P_USER_GROUP,bar", "state");
    });

    it("should throw if role cannot be determined", () => {
      const event = structuredClone(mockEvent);
      event.headers["x-api-key"] = encodeJwt({
        ...mockToken,
        "custom:ismemberof": "invalid test value",
      });
      expect(getUserDetailsFromEvent(event)).rejects.toThrow(
        "request a Job Code"
      );
    });

    it("should use email as username if EUA ID cannot be found", async () => {
      const event = structuredClone(mockEvent);
      event.headers["x-api-key"] = encodeJwt({
        ...mockToken,
        identities: [],
      });

      const result = await getUserDetailsFromEvent(event);

      expect(result.username).toBe(mockToken.email);
    });
  });
});
