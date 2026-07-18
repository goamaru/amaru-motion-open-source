/** Safe development default; deployments should set AUTH_ALLOWED_EMAIL_DOMAIN. */
export const DEFAULT_ALLOWED_EMAIL_DOMAIN = "example.com";

export function getAllowedEmailDomain(): string {
  return (
    process.env.AUTH_ALLOWED_EMAIL_DOMAIN?.trim().toLowerCase() ||
    DEFAULT_ALLOWED_EMAIL_DOMAIN
  );
}

/**
 * Domain allowlist for sign-in. Compares the part after the last "@"
 * exactly against the configured domain — endsWith() would let lookalike
 * domains through.
 */
export function isAllowedSignInEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at === normalized.length - 1) return false;
  return normalized.slice(at + 1) === getAllowedEmailDomain();
}
