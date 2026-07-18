import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { clearChatMessages, listChatMessages } from "@/lib/chat-memory";

export async function DELETE() {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    await clearChatMessages();
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to clear chat history";
    console.error("[chat/history] Delete error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const url = new URL(req.url);
    const limit = Math.min(
      Math.max(Number(url.searchParams.get("limit") ?? "50"), 1),
      100
    );

    return NextResponse.json(await listChatMessages(limit));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to load chat history";
    console.error("[chat/history] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
