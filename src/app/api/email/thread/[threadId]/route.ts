import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getThread, getThreadSummaries } from "@/lib/google-gmail";

/**
 * GET /api/email/thread/[threadId]
 * Returns all messages in a Gmail thread, sorted oldest-first.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const startedAt = Date.now();

  try {
    const { threadId } = await params;

    if (!threadId?.trim()) {
      return NextResponse.json(
        { error: "Thread ID is required" },
        { status: 400 }
      );
    }

    const view = new URL(req.url).searchParams.get("view");
    const messages =
      view === "summary"
        ? await getThreadSummaries(threadId)
        : await getThread(threadId);

    console.info("[api/email/thread] GET", {
      threadId,
      view: view === "summary" ? "summary" : "full",
      count: messages.length,
      durationMs: Date.now() - startedAt,
    });

    return NextResponse.json(messages);
  } catch (error) {
    console.error("[email/thread] Failed to fetch thread:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch thread",
      },
      { status: 500 }
    );
  }
}
