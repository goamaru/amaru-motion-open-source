"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { AlertCircle, ArrowRight, Loader2 } from "lucide-react";
import { KittOrb } from "./kitt-orb";
import { useKittChat, type KittChatMessage } from "@/lib/use-kitt-chat";
import {
  markdownToHtml,
  CHAT_MARKDOWN_ALLOWED_TAGS,
  CHAT_MARKDOWN_ALLOWED_ATTR,
} from "@/lib/chat-markdown";
import { CHAT_SUGGESTED_CHIPS, deriveVoiceDotState, getChipPrompt } from "@/lib/chat-helpers";
import {
  loadVoiceEnabledPreference,
  persistVoiceEnabledPreference,
} from "@/lib/kitt-voice-preference";
import { cn } from "@/lib/utils";

const VOICE_AVAILABILITY_POLL_MS = 30_000;

/**
 * KITT (assistant) messages render left, in a serif bubble with a small orb
 * avatar; user messages render right, in an ember DM Sans bubble. Both run
 * through the same shared `markdownToHtml` + DOMPurify the Command rail uses
 * (see chat-panel.tsx's SidebarMessage) so a real reply with a table/list/
 * bold renders identically wherever the shared thread is shown.
 *
 * `thinking` swaps the KITT bubble's content for the typing dots — true only
 * for the empty assistant placeholder `useKittChat` appends the instant a
 * send starts, before the first streamed chunk arrives. An empty bubble
 * would read as a broken reply, not a quiet one.
 */
function ChatBubble({ message, thinking = false }: { message: KittChatMessage; thinking?: boolean }) {
  const isKitt = message.role === "assistant";
  const sanitizedHtml = useMemo(
    () =>
      DOMPurify.sanitize(markdownToHtml(message.content), {
        ALLOWED_TAGS: [...CHAT_MARKDOWN_ALLOWED_TAGS],
        ALLOWED_ATTR: [...CHAT_MARKDOWN_ALLOWED_ATTR],
      }),
    [message.content]
  );

  if (isKitt) {
    return (
      <div className="chat-row kitt">
        <KittOrb size="xs" showLabel={false} showGlow={false} />
        {thinking ? (
          <div className="chat-typing" role="status" aria-label="KITT is thinking">
            <span />
            <span />
            <span />
          </div>
        ) : (
          <div className="chat-bubble" dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
        )}
      </div>
    );
  }

  return (
    <div className="chat-row user">
      <div className="chat-bubble user" dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
    </div>
  );
}

/**
 * The Chat screen — KITT's full conversation. Centred column, fixed
 * composer. Renders the exact same shared thread as Command's KITT rail
 * (`useKittChat` talks to the same `/api/chat` + `/api/chat/history`
 * endpoints `chat-panel.tsx` does) — sending here shows up in the rail, and
 * vice versa, the next time either mounts.
 */
export function ChatScreen() {
  const { messages, input, setInput, streaming, error, loadingHistory, sendMessage } =
    useKittChat();
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Real voice state, not a decorative dot: availability comes from the same
  // /api/kitt/speak health check the Command rail polls, and the mute
  // preference is the exact same localStorage key that rail's foot-button
  // reads/writes (kitt-voice-preference.ts) — muting here mutes there too,
  // the next time either mounts.
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => loadVoiceEnabledPreference());
  const [voiceAvailable, setVoiceAvailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function checkVoice() {
      try {
        const res = await fetch("/api/kitt/speak");
        const data = await res.json().catch(() => null);
        if (!cancelled) setVoiceAvailable(Boolean(res.ok && data?.available));
      } catch {
        if (!cancelled) setVoiceAvailable(false);
      }
    }
    void checkVoice();
    const interval = setInterval(checkVoice, VOICE_AVAILABILITY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    persistVoiceEnabledPreference(voiceEnabled);
  }, [voiceEnabled]);

  useEffect(() => {
    if (scrollRef.current) {
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
      });
    }
  }, [messages]);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      sendMessage(input);
    }
  }

  // Suggested chips prefill the composer rather than auto-send: they're
  // quick-reply phrasing, not standalone prompts, and the real thread's last
  // message won't always be the one they're answering — see chat-helpers.ts.
  function handleChipClick(chipId: string) {
    const prompt = getChipPrompt(chipId);
    if (!prompt) return;
    setInput(prompt);
    inputRef.current?.focus();
  }

  const hasMessages = messages.length > 0;
  const lastIndex = messages.length - 1;
  const voiceState = deriveVoiceDotState({ available: voiceAvailable, enabled: voiceEnabled });
  const voiceTitle =
    voiceState === "offline"
      ? "Voice server offline"
      : voiceState === "muted"
        ? "KITT voice is muted — click to unmute"
        : "KITT voice is on — click to mute";

  return (
    <div className="chat">
      <div className="chat-scroll scroll" ref={scrollRef}>
        <div className="chat-col">
          <div className="chat-intro">
            <KittOrb size="sm" />
            <p className="chat-intro-line">Your day, thought through. Ask me anything.</p>
          </div>

          {loadingHistory && (
            <div className="chat-loading">
              <Loader2 className="animate-spin" aria-hidden="true" />
              Loading conversation…
            </div>
          )}

          {!loadingHistory && !hasMessages && (
            <p className="chat-empty">Ask KITT anything about your schedule, tasks, or clients.</p>
          )}

          {!loadingHistory &&
            messages.map((message, i) => (
              <ChatBubble
                key={message.id}
                message={message}
                thinking={streaming && i === lastIndex && message.role === "assistant" && message.content === ""}
              />
            ))}
        </div>
      </div>

      <div className="chat-composer">
        <div className="chat-composer-inner">
          {error && (
            <div className="chat-error" role="alert">
              <AlertCircle aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="chat-chips">
            {CHAT_SUGGESTED_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                className={cn("chat-chip", chip.tone === "ember" && "is-ember")}
                onClick={() => handleChipClick(chip.id)}
              >
                {chip.label}
              </button>
            ))}
          </div>

          <div className="chat-input-row">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Message KITT…"
              disabled={streaming}
            />
            <button
              type="button"
              className={cn("chat-voice", `is-${voiceState}`)}
              onClick={() => setVoiceEnabled((prev) => !prev)}
              aria-pressed={voiceEnabled}
              title={voiceTitle}
            >
              <span className="dot" aria-hidden="true" />
              VOICE
            </button>
            <button
              type="button"
              className="chat-send"
              onClick={() => sendMessage(input)}
              disabled={!input.trim() || streaming}
              aria-label="Send message"
            >
              {streaming ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <ArrowRight aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
