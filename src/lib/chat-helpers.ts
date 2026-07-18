/**
 * Pure display/behaviour helpers for the standalone Chat screen
 * (`src/components/workbench/chat-screen.tsx`). No React, no I/O.
 */

export interface ChatSuggestedChip {
  id: string;
  label: string;
  /** What clicking the chip puts in the composer — see `getChipPrompt`. */
  prompt: string;
  /** "ember" gets the primary/warm treatment; "ghost" is the quiet default. */
  tone: "ember" | "ghost";
}

/**
 * The composer's three suggested-action chips, per the source
 * ("Send it" / "Hold for review" / "Find me 30 minutes tomorrow").
 *
 * These are quick replies into the *real* shared conversation, not canned
 * prompts scoped to a specific KITT message — the real thread's last message
 * may not be the mock's "want me to send it, or hold for review?" question,
 * so a click **prefills the composer** (does not auto-send). That lets the
 * person glance at the real thread above, add a word of context if the
 * canned phrase needs it, then send it themselves — a real, visible action
 * either way, never a no-op.
 */
export const CHAT_SUGGESTED_CHIPS: readonly ChatSuggestedChip[] = [
  { id: "send-it", label: "Send it", prompt: "Send it.", tone: "ember" },
  {
    id: "hold-for-review",
    label: "Hold for review",
    prompt: "Hold it for my review instead.",
    tone: "ghost",
  },
  {
    id: "find-30",
    label: "Find me 30 minutes tomorrow",
    prompt: "Find me 30 minutes free tomorrow.",
    tone: "ghost",
  },
] as const;

/** The prompt text a chip prefills, or `undefined` for an unknown id. */
export function getChipPrompt(id: string): string | undefined {
  return CHAT_SUGGESTED_CHIPS.find((chip) => chip.id === id)?.prompt;
}

export type VoiceDotState = "live" | "muted" | "offline";

/**
 * The composer's VOICE dot, wired to KITT's real TTS state rather than a
 * decorative always-on light (see `/api/kitt/speak` GET, checked by both the
 * Command rail and this screen):
 *   - "offline" — the voice server isn't reachable right now. Takes priority
 *     over the user's own preference: a muted-but-available state and an
 *     offline one must never look the same.
 *   - "muted"   — reachable, but the person turned the sound off.
 *   - "live"    — reachable and on; the dot pulses green.
 */
export function deriveVoiceDotState(params: {
  available: boolean;
  enabled: boolean;
}): VoiceDotState {
  if (!params.available) return "offline";
  if (!params.enabled) return "muted";
  return "live";
}
