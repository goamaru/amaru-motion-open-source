import { auth } from "@/lib/auth";

const isDevBypass =
  process.env.DEV_BYPASS_AUTH === "true" && process.env.NODE_ENV !== "production";

/**
 * Shared auth guard for API routes.
 * Returns a 401 Response if the request is unauthorized, or null if authorized.
 * Respects DEV_BYPASS_AUTH in non-production environments.
 */
export async function requireAuth(): Promise<Response | null> {
  if (isDevBypass) return null;
  const session = await auth();
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
