"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { KittOrb } from "./kitt-orb";
import { ChatPanel } from "@/components/chat-panel";
import { Loader2, Pause, Play, RefreshCw, Volume2, VolumeX } from "lucide-react";
import type { BriefingData } from "@/lib/briefing";
import { splitEmberTimes } from "@/lib/command-view-helpers";
import {
  loadVoiceEnabledPreference,
  persistVoiceEnabledPreference,
} from "@/lib/kitt-voice-preference";

type Urgency = "calm" | "normal" | "urgent";

function generateCoachingMessage(data: BriefingData | null): { text: string; urgency: Urgency } {
  if (!data) return { text: "Connecting to your calendar...", urgency: "calm" };

  const now = new Date();
  const hour = now.getHours();
  const { calendar, tasks, emails } = data;

  // Find next meeting
  const upcomingEvents = calendar.events.filter((e) => {
    if (!e.time || e.time === "All day") return false;
    const [timePart, meridiem] = e.time.split(" ");
    if (!timePart || !meridiem) return false;
    const [h, m] = timePart.split(":").map(Number);
    let hour24 = h;
    if (meridiem === "PM" && h !== 12) hour24 += 12;
    if (meridiem === "AM" && h === 12) hour24 = 0;
    return hour24 * 60 + (m || 0) > now.getHours() * 60 + now.getMinutes();
  });

  const nextMeeting = upcomingEvents[0];
  const urgentTasks = tasks.items.filter((t) => t.priority <= 2);
  const overdueTasks = tasks.items.filter(
    (t) => t.deadline && new Date(t.deadline + "T23:59:59") < now
  );

  // Morning coaching
  if (hour < 10) {
    if (urgentTasks.length > 0) {
      return { text: `You have ${urgentTasks.length} urgent task${urgentTasks.length > 1 ? "s" : ""}. I'd start with "${urgentTasks[0].title}" before your first call.`, urgency: "urgent" };
    }
    if (nextMeeting) {
      return { text: `Your first call is "${nextMeeting.title}" at ${nextMeeting.time}. Good window for deep work until then.`, urgency: "normal" };
    }
    return { text: "Clear morning — perfect for deep work. What's your top priority today?", urgency: "calm" };
  }

  // Midday coaching
  if (hour < 14) {
    if (overdueTasks.length > 0) {
      return { text: `${overdueTasks.length} overdue task${overdueTasks.length > 1 ? "s" : ""} need attention. Want me to reschedule?`, urgency: "urgent" };
    }
    if (emails.unread > 3) {
      return { text: `${emails.unread} unread emails. Want me to draft quick replies to the important ones?`, urgency: "normal" };
    }
    if (nextMeeting) {
      return { text: `Next up: "${nextMeeting.title}" at ${nextMeeting.time}. Need anything prepped?`, urgency: "normal" };
    }
    return { text: "You're in the flow. No urgent blockers right now.", urgency: "calm" };
  }

  // Afternoon coaching
  if (hour < 17) {
    const remainingTasks = tasks.total;
    if (remainingTasks > 0) {
      return { text: `${remainingTasks} task${remainingTasks > 1 ? "s" : ""} still active today. Let's prioritize the rest of the afternoon.`, urgency: "normal" };
    }
    if (nextMeeting) {
      return { text: `"${nextMeeting.title}" at ${nextMeeting.time} — then you can start winding down.`, urgency: "calm" };
    }
    return { text: "Afternoon is open. Good time for follow-ups and email catch-up.", urgency: "calm" };
  }

  // Evening
  return { text: "End of day. Review tomorrow's calendar and prep anything urgent.", urgency: "calm" };
}

function buildSpokenBriefing(data: BriefingData): string {
  const topTask = data.tasks.items[0];
  const nextMeeting = data.calendar.events.find((event) => !event.isHold);
  const parts: string[] = [
    `${data.greeting}.`,
    `You have ${data.calendar.events.filter((event) => !event.isHold).length} meeting${data.calendar.events.filter((event) => !event.isHold).length === 1 ? "" : "s"} today.`,
  ];

  if (topTask) {
    parts.push(`Your first focus should be ${topTask.title}.`);
  } else {
    parts.push("There are no active task blockers right now.");
  }

  if (nextMeeting) {
    parts.push(`Your next meeting is ${nextMeeting.title} at ${nextMeeting.time}.`);
  }

  if (data.emails.unread > 0) {
    parts.push(`You also have ${data.emails.unread} unread email${data.emails.unread === 1 ? "" : "s"}.`);
  }

  if (data.holds.pending > 0) {
    parts.push(`${data.holds.pending} scheduling hold${data.holds.pending === 1 ? "" : "s"} still need attention.`);
  }

  return parts.join(" ");
}

const QUICK_ACTIONS = [
  { label: "What should I focus on?", prompt: "What should I focus on today?" },
  { label: "Find free time", prompt: "When am I free today? Find open slots." },
  { label: "Schedule my tasks", prompt: "Schedule all my pending tasks into open calendar slots. Show me a preview first." },
  { label: "Draft a follow-up", prompt: "Help me draft a follow-up email." },
];

const LAST_AUTO_PROMPT_STORAGE_KEY = "amaru-motion-kitt-last-auto-prompt";
const REPEATED_AUTO_PROMPT_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const VOICE_HEALTH_POLL_MS = 30 * 1000;

function loadLastAutoPrompt(): { text: string; spokenAt: number } | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(LAST_AUTO_PROMPT_STORAGE_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as { text?: unknown; spokenAt?: unknown };
    if (typeof parsed.text !== "string" || typeof parsed.spokenAt !== "number") {
      return null;
    }
    return { text: parsed.text, spokenAt: parsed.spokenAt };
  } catch {
    return null;
  }
}

function persistLastAutoPrompt(text: string, spokenAt: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      LAST_AUTO_PROMPT_STORAGE_KEY,
      JSON.stringify({ text, spokenAt })
    );
  } catch {
    // non-fatal
  }
}

export function LeftSidebar() {
  const [briefing, setBriefing] = useState<BriefingData | null>(null);
  const [kittMessage, setKittMessage] = useState("Connecting to your calendar...");
  const [kittSpeaking, setKittSpeaking] = useState(false);
  const [kittGenerating, setKittGenerating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => loadVoiceEnabledPreference());
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [kittPaused, setKittPaused] = useState(false);
  const [pendingChatMessage, setPendingChatMessage] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSpokenRef = useRef<string>("");
  const lastAutoPromptRef = useRef<{ text: string; spokenAt: number } | null>(loadLastAutoPrompt());
  const voiceAvailableRef = useRef(false);

  const checkVoiceAvailability = useCallback(async (): Promise<boolean> => {
    try {
      const response = await fetch("/api/kitt/speak");
      const data = await response.json();
      const available = data.available === true;
      setVoiceAvailable(available);
      voiceAvailableRef.current = available;
      return available;
    } catch {
      setVoiceAvailable(false);
      voiceAvailableRef.current = false;
      return false;
    }
  }, []);

  useEffect(() => {
    void checkVoiceAvailability();
    const interval = setInterval(() => {
      void checkVoiceAvailability();
    }, VOICE_HEALTH_POLL_MS);
    return () => clearInterval(interval);
  }, [checkVoiceAvailability]);

  useEffect(() => {
    persistVoiceEnabledPreference(voiceEnabled);
    if (!voiceEnabled && audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
      setKittSpeaking(false);
      setKittGenerating(false);
    }
  }, [voiceEnabled]);

  useEffect(() => {
    if (!kittPaused) return;

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }

    setPendingChatMessage(null);
    setKittSpeaking(false);
    setKittGenerating(false);
  }, [kittPaused]);

  // Speak a coaching message via Chatterbox TTS
  const speak = useCallback(async (
    text: string,
    urgency: "calm" | "normal" | "urgent" = "normal",
    mode: "auto" | "manual" = "auto"
  ) => {
    if (kittPaused) return;
    if (!voiceEnabled) return;
    // Check ref directly to avoid stale closure
    if (!voiceAvailableRef.current) return;
    if (text === lastSpokenRef.current) return; // Don't repeat

    if (mode === "auto") {
      const lastAutoPrompt = lastAutoPromptRef.current;
      const isRepeatedPrompt =
        lastAutoPrompt?.text === text &&
        Date.now() - lastAutoPrompt.spokenAt < REPEATED_AUTO_PROMPT_COOLDOWN_MS;
      if (isRepeatedPrompt) return;
    }

    try {
      setKittGenerating(true);

      const res = await fetch("/api/kitt/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, urgency }),
      });

      if (!res.ok) {
        setKittGenerating(false);
        return;
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setKittGenerating(false);

      // Stop any currently playing audio
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }

      const audio = new Audio(url);
      audioRef.current = audio;
      setKittSpeaking(true);

      audio.onended = () => {
        setKittSpeaking(false);
        URL.revokeObjectURL(url);
        audioRef.current = null;
      };

      audio.onerror = () => {
        setKittSpeaking(false);
        URL.revokeObjectURL(url);
        audioRef.current = null;
      };

      await audio.play();
      lastSpokenRef.current = text;
      if (mode === "auto") {
        const spokenAt = Date.now();
        lastAutoPromptRef.current = { text, spokenAt };
        persistLastAutoPrompt(text, spokenAt);
      }
    } catch {
      setKittGenerating(false);
      setKittSpeaking(false);
    }
  }, [kittPaused, voiceEnabled]);

  const fetchBriefing = useCallback(async () => {
    try {
      const [res] = await Promise.all([
        fetch("/api/briefing"),
        checkVoiceAvailability(),
      ]);
      if (res.ok) {
        const data: BriefingData = await res.json();
        setBriefing(data);
        const { text: msg } = generateCoachingMessage(data);
        setKittMessage(msg);
      }
    } catch {
      setKittMessage("I'm having trouble reaching your calendar. Check the connection.");
    } finally {
      setLoading(false);
    }
  }, [checkVoiceAvailability]);

  useEffect(() => {
    fetchBriefing();
    // Refresh briefing every 5 minutes
    const interval = setInterval(fetchBriefing, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [fetchBriefing]);

  useEffect(() => {
    if (!briefing || loading) return;
    if (!voiceAvailable) return;

    const { text: msg, urgency } = generateCoachingMessage(briefing);
    const hour = new Date().getHours();
    const spokenMessage = hour < 12 ? buildSpokenBriefing(briefing) : msg;

    void speak(spokenMessage, urgency);
  }, [briefing, loading, speak, voiceAvailable]);

  useEffect(() => {
    const handleRefresh = () => {
      void fetchBriefing();
    };

    window.addEventListener("amaru:briefing-refresh", handleRefresh);
    return () => {
      window.removeEventListener("amaru:briefing-refresh", handleRefresh);
    };
  }, [fetchBriefing]);

  function handleAction(prompt: string) {
    setPendingChatMessage(prompt);
  }

  function handleRefresh() {
    setLoading(true);
    fetchBriefing();
  }

  const voiceLive = voiceAvailable && voiceEnabled && !kittPaused;
  const voiceStatusLabel = kittPaused
    ? "KITT PAUSED"
    : !voiceAvailable
      ? "VOICE OFFLINE"
      : !voiceEnabled
        ? "VOICE MUTED"
        : kittSpeaking
          ? "VOICE ON · SPEAKING"
          : "VOICE ON · LISTENING";

  return (
    <aside className="wb-side">
      {/* KITT section */}
      <div className="side-kitt">
        <KittOrb speaking={kittSpeaking} generating={kittGenerating} size="md" />

        {/* KITT's one line — italic Newsreader, times in ember (per the source) */}
        <div className="coach">
          {loading ? (
            <span className="flex items-center gap-2 text-[11px] text-[rgba(255,255,255,0.30)]">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading briefing…
            </span>
          ) : (
            <>
              <p className="cmd-kitt-line">
                {splitEmberTimes(kittMessage).map((segment, i) =>
                  segment.isTime ? (
                    <span key={i} className="cmd-kitt-time">
                      {segment.text}
                    </span>
                  ) : (
                    <span key={i}>{segment.text}</span>
                  )
                )}
              </p>
              {!loading && kittMessage.includes("?") && (
                <div className="mt-2 flex items-center justify-center gap-2">
                  <button onClick={() => handleAction("Yes, do it.")} disabled={kittPaused} className="qa-btn">Yes, do it</button>
                  <button onClick={() => handleAction("Tell me more about that.")} disabled={kittPaused} className="qa-btn">Tell me more</button>
                  <button onClick={() => handleAction("Not right now. What else is on my plate?")} disabled={kittPaused} className="qa-btn">Not now</button>
                </div>
              )}
            </>
          )}
        </div>
        {!loading && kittGenerating && (
          <div className="flex items-center justify-center gap-2">
            <Loader2 className="h-3 w-3 animate-spin" style={{ color: "var(--wb-accent)" }} />
            <span className="text-[10px]" style={{ color: "var(--wb-accent-82)" }}>
              KITT is preparing to speak…
            </span>
          </div>
        )}

        {/* Quick stats */}
        {briefing && (
          <div className="stats">
            <span>
              <b>{briefing.calendar.events.length}</b> meetings
            </span>
            <span>
              <b>{briefing.tasks.total}</b> tasks
            </span>
            <span>
              <b>{briefing.emails.unread}</b> emails
            </span>
          </div>
        )}
      </div>

      <div className="side-divider" />

      {/* Quick action buttons — wired to chat */}
      <div className="qa">
        {QUICK_ACTIONS.map((action) => (
          <button
            key={action.label}
            className="qa-btn"
            onClick={() => handleAction(action.prompt)}
            disabled={kittPaused}
          >
            {action.label}
          </button>
        ))}
      </div>

      <div className="side-divider" />

      <ChatPanel
        pendingMessage={pendingChatMessage}
        onMessageConsumed={() => setPendingChatMessage(null)}
        paused={kittPaused}
      />

      {/* Live voice state, per the source's green "VOICE ON · LISTENING" dot.
          Offline/muted/paused are shown too — the voice server going away must
          never be something the user has to guess at. */}
      <div className={`cmd-kitt-status${voiceLive ? "" : " is-off"}`}>
        <span className="dot" />
        {voiceStatusLabel}
      </div>

      <div className="side-foot">
        <button
          className="foot-btn"
          onClick={handleRefresh}
          title="Refresh briefing"
          aria-label="Refresh briefing"
        >
          <RefreshCw className={loading ? "animate-spin" : ""} />
        </button>
        <button
          className={`foot-btn${kittPaused ? " on" : ""}`}
          onClick={() => setKittPaused((prev) => !prev)}
          title={kittPaused ? "Resume KITT" : "Pause KITT"}
        >
          {kittPaused ? <Play /> : <Pause />}
          <span>{kittPaused ? "Resume" : "Pause"}</span>
        </button>
        <button
          className={`foot-btn${voiceEnabled && voiceAvailable ? " on" : ""}`}
          onClick={() => setVoiceEnabled(!voiceEnabled)}
          title={voiceAvailable ? (voiceEnabled ? "Mute KITT" : "Unmute KITT") : "Voice server offline"}
        >
          {voiceEnabled ? <Volume2 /> : <VolumeX />}
          <span>{!voiceAvailable ? "Offline" : voiceEnabled ? "Voice on" : "Muted"}</span>
        </button>
      </div>
    </aside>
  );
}
