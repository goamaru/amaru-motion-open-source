import { describe, it, expect } from "vitest";
import {
  DEFAULT_ALLOWED_EMAIL_DOMAIN,
  getAllowedEmailDomain,
  isAllowedSignInEmail,
} from "@/lib/auth-allowlist";

describe("isAllowedSignInEmail", () => {
  it("accepts the owner's address", () => {
    expect(isAllowedSignInEmail("alex@example.com")).toBe(true);
  });

  it("accepts any mailbox on the allowed domain", () => {
    expect(isAllowedSignInEmail("assistant@example.com")).toBe(true);
  });

  it("accepts mixed-case and padded addresses", () => {
    expect(isAllowedSignInEmail("alex@example.com")).toBe(true);
    expect(isAllowedSignInEmail("  alex@example.com  ")).toBe(true);
  });

  it("rejects other domains", () => {
    expect(isAllowedSignInEmail("someone@outside.test")).toBe(false);
  });

  it("rejects lookalike domains that merely end with the allowed domain", () => {
    expect(isAllowedSignInEmail("attacker@evilexample.com")).toBe(false);
  });

  it("rejects subdomains and suffixed domains", () => {
    expect(isAllowedSignInEmail("user@mail.example.com")).toBe(false);
    expect(isAllowedSignInEmail("user@example.com.evil.io")).toBe(false);
  });

  it("rejects missing or malformed addresses", () => {
    expect(isAllowedSignInEmail(null)).toBe(false);
    expect(isAllowedSignInEmail(undefined)).toBe(false);
    expect(isAllowedSignInEmail("")).toBe(false);
    expect(isAllowedSignInEmail("no-at-sign")).toBe(false);
    expect(isAllowedSignInEmail("@example.com")).toBe(false);
    expect(isAllowedSignInEmail("alex@")).toBe(false);
  });
});

describe("getAllowedEmailDomain", () => {
  it("uses a safe example domain by default", () => {
    expect(DEFAULT_ALLOWED_EMAIL_DOMAIN).toBe("example.com");
    expect(getAllowedEmailDomain()).toBe("example.com");
  });
});
