/** Display-only helpers for the email view. Pure; no React, no I/O. */

const STOP_TLDS = new Set(["co", "com", "org", "net", "io", "uk", "us", "gov", "edu"]);

export function getInitials(nameOrEmail: string): string {
  const raw = (nameOrEmail ?? "").trim();
  if (!raw) return "";
  const namePart = raw.includes("@") ? raw.split("@")[0].replace(/[._-]+/g, " ") : raw;
  const words = namePart.split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0][0]!.toUpperCase();
  return (words[0][0]! + words[1][0]!).toUpperCase();
}

export function deriveCompanyFromEmail(email: string): string {
  const at = (email ?? "").split("@")[1];
  if (!at) return "";
  const parts = at.split(".").filter(Boolean);
  // Walk from the right past known TLD segments to the org label.
  let i = parts.length - 1;
  while (i > 0 && STOP_TLDS.has(parts[i].toLowerCase())) i--;
  const org = parts[i] ?? "";
  return org ? org.charAt(0).toUpperCase() + org.slice(1) : "";
}

export function formatToLine(isToMe: boolean, toHeader: string): string {
  if (isToMe) return "to me";
  const name = (toHeader ?? "").split("<")[0].trim() || toHeader;
  return `to ${name}`;
}

/**
 * Label dot colours. The design's label palette is blue / green / amber —
 * ember is the one warm accent (selection, focus) and orange is reserved for
 * HubSpot, so neither is used here.
 */
const LABEL_DOT_COLORS = ["#7EA6F0", "#4ADE80", "#E3B34E"] as const;

/**
 * Colour for a label's dot: the user's own Gmail colour when they set one,
 * otherwise a colour derived from the label id so it stays stable across
 * renders (a real account can have ~100 labels, so they must not reshuffle).
 */
export function labelDotColor(labelId: string, gmailColor?: string): string {
  if (gmailColor) return gmailColor;
  const id = labelId ?? "";
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return LABEL_DOT_COLORS[hash % LABEL_DOT_COLORS.length]!;
}
