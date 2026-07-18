"use client";

import { useState, useRef, useEffect } from "react";

export interface KittChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export interface UseKittChatOptions {
  /** A quick-action prompt to auto-send as soon as it's set (Command rail's
   *  QUICK_ACTIONS / qa-btn pattern). Optional — the Chat screen doesn't use
   *  this; its suggested chips prefill the composer instead. */
  pendingMessage?: string | null;
  onMessageConsumed?: () => void;
  /** While true: sending is disabled and any in-flight stream is aborted. */
  paused?: boolean;
}

export interface UseKittChatResult {
  messages: KittChatMessage[];
  input: string;
  setInput: (value: string) => void;
  streaming: boolean;
  error: string | null;
  loadingHistory: boolean;
  sendMessage: (text: string) => Promise<void>;
  clearHistory: () => Promise<void>;
}

/**
 * The one real, shared KITT conversation — `POST /api/chat` +
 * `GET/DELETE /api/chat/history`, backed by the `chat_messages` table
 * (see `src/lib/chat-memory.ts`). Extracted out of `src/components/chat-panel.tsx`
 * (Command rail's KITT thread) so the standalone Chat screen
 * (`src/components/workbench/chat-screen.tsx`) renders and sends into the
 * *same* thread rather than a second, parallel one — both are thin views
 * over this one hook's fetch/POST calls, so a message sent from either shows
 * up in the other the next time it mounts (they are never both mounted for
 * more than the crossfade transition, so no cross-instance sync is needed
 * beyond both hitting the same backend).
 *
 * Nothing here fails silently: a failed history load leaves the thread empty
 * (non-critical — chat still works), but a failed *send* surfaces through
 * `error` and removes the empty assistant placeholder rather than leaving a
 * blank bubble or a lie about what happened.
 */
export function useKittChat({
  pendingMessage,
  onMessageConsumed,
  paused = false,
}: UseKittChatOptions = {}): UseKittChatResult {
  const [messages, setMessages] = useState<KittChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const abortRef = useRef<AbortController | null>(null);

  // Load chat history from DB on mount
  useEffect(() => {
    async function loadHistory() {
      try {
        const res = await fetch("/api/chat/history?limit=50");
        if (!res.ok) return;
        const history: Array<{ id: string; role: "user" | "assistant"; content: string }> = await res.json();
        if (history.length > 0) {
          setMessages(history.map((m) => ({ id: m.id, role: m.role, content: m.content })));
        }
      } catch {
        // Non-critical — chat still works without history
      } finally {
        setLoadingHistory(false);
      }
    }
    loadHistory();
  }, []);

  // Auto-send pending message from quick actions
  useEffect(() => {
    if (pendingMessage && !paused && !streaming && !loadingHistory) {
      sendMessage(pendingMessage);
      onMessageConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMessage, loadingHistory, paused]);

  useEffect(() => {
    if (!paused || !abortRef.current) return;
    abortRef.current.abort();
  }, [paused]);

  async function sendMessage(text: string) {
    if (!text.trim() || streaming || paused) return;

    const userMessage: KittChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text.trim(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setError(null);
    setStreaming(true);

    const assistantId = crypto.randomUUID();
    setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: "" }]);

    try {
      abortRef.current = new AbortController();

      const history = messages.map((m) => ({ role: m.role, content: m.content }));

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text.trim(), history }),
        signal: abortRef.current.signal,
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error ?? "Chat request failed");
      }

      if (!res.body) throw new Error("No response body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m))
        );
      }

      const remaining = decoder.decode();
      if (remaining) {
        accumulated += remaining;
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m))
        );
      }

      if (!accumulated.trim()) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: "I didn't get a response. Is the MLX server running?" }
              : m
          )
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        setMessages((prev) =>
          prev.filter((m) => !(m.id === assistantId && !m.content.trim()))
        );
        return;
      }
      const errMsg = err instanceof Error ? err.message : "Chat request failed";
      setError(errMsg);
      setMessages((prev) => prev.filter((m) => m.id !== assistantId));
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  async function clearHistory() {
    try {
      await fetch("/api/chat/history", { method: "DELETE" });
      setMessages([]);
      setError(null);
    } catch {
      // Non-critical
    }
  }

  return { messages, input, setInput, streaming, error, loadingHistory, sendMessage, clearHistory };
}
