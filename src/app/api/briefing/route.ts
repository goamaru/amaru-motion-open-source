import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { buildBriefingData } from "@/lib/briefing";

export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;
  return NextResponse.json(await buildBriefingData());
}
