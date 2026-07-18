import { describe, expect, it } from "vitest";

import { isGoogleReauthError, needsGoogleReconnect } from "../google-reauth";

describe("Google reauthorization detection", () => {
  it("recognizes the raw API payload previously returned by Gmail routes", () => {
    expect(isGoogleReauthError({ error: "invalid_grant" })).toBe(true);
  });

  it("recognizes Google's nested token refresh response", () => {
    expect(
      isGoogleReauthError({
        response: {
          data: {
            error: "invalid_grant",
            error_description: "Token has been expired or revoked",
          },
        },
      })
    ).toBe(true);
  });

  it("does not classify an unrelated Gmail failure as a reconnect", () => {
    expect(needsGoogleReconnect(new Error("Gmail request timed out"))).toBe(false);
  });
});
