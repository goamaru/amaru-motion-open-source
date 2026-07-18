import { query } from "./db";
import type { ChatMessage } from "./types";

export async function appendChatMessage(
  role: "user" | "assistant",
  content: string
): Promise<void> {
  await query(
    `INSERT INTO chat_messages (role, content) VALUES ($1, $2)`,
    [role, content]
  );
}

export async function listChatMessages(limit = 50): Promise<ChatMessage[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const messages = await query<ChatMessage>(
    `SELECT id, role, content, created_at
     FROM chat_messages
     WHERE role IN ('user', 'assistant')
     ORDER BY created_at DESC
     LIMIT $1`,
    [safeLimit]
  );

  return messages.reverse();
}

export async function clearChatMessages(): Promise<void> {
  await query("DELETE FROM chat_messages");
}
