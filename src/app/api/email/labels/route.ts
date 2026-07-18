import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { listLabels } from "@/lib/google-gmail";

/**
 * GET /api/email/labels — List all Gmail labels for the label picker.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const labels = await listLabels();
    return NextResponse.json(labels);
  } catch (error) {
    console.error("Failed to list labels:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to list labels" },
      { status: 500 }
    );
  }
}
