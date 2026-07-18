import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { isHubSpotConfigured, logEmailToHubSpot } from "@/lib/hubspot";

/**
 * GET /api/integrations/hubspot — Check if HubSpot is configured.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  return NextResponse.json({ configured: await isHubSpotConfigured() });
}

/**
 * POST /api/integrations/hubspot — Log an email to HubSpot (opt-in).
 * Body: { to, from, subject, body, direction? }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { to, from, subject, body, direction } = await req.json();

    if (!to || !subject) {
      return NextResponse.json(
        { error: "to and subject are required" },
        { status: 400 }
      );
    }

    const result = await logEmailToHubSpot({
      to,
      from: from ?? "me",
      subject,
      body: body ?? "",
      direction,
    });

    if (!result.success) {
      return NextResponse.json(
        { error: result.error ?? "Failed to log to HubSpot" },
        { status: 500 }
      );
    }

    return NextResponse.json(result);
  } catch (error) {
    console.error("HubSpot route error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed" },
      { status: 500 }
    );
  }
}
