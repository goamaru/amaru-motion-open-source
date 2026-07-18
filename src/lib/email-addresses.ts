export interface ParsedEmailAddress {
  raw: string;
  email: string;
  displayName: string | null;
}

export function extractEmail(value: string): string {
  const match = value.match(/<([^>]+)>/);
  if (match) return match[1].trim();
  return value.trim();
}

export function extractDisplayName(value: string): string | null {
  const trimmed = value.trim();
  const angleIndex = trimmed.lastIndexOf("<");
  if (angleIndex === -1) return null;

  const maybeName = trimmed.slice(0, angleIndex).trim().replace(/^"|"$/g, "").trim();
  return maybeName || null;
}

export function formatAddress(email: string, displayName?: string | null): string {
  const cleanEmail = extractEmail(email).trim();
  if (!cleanEmail) return "";

  const cleanName = displayName?.trim().replace(/\s+/g, " ") ?? "";
  if (!cleanName) return cleanEmail;

  const quotedName = /[",]/.test(cleanName)
    ? `"${cleanName.replace(/"/g, '\\"')}"`
    : cleanName;

  return `${quotedName} <${cleanEmail}>`;
}

export function splitAddressHeader(value: string): string[] {
  if (!value.trim()) return [];

  const addresses: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    const previous = value[i - 1];

    if (character === '"' && previous !== "\\") {
      inQuotes = !inQuotes;
    } else if (character === "<" && !inQuotes) {
      angleDepth += 1;
    } else if (character === ">" && !inQuotes && angleDepth > 0) {
      angleDepth -= 1;
    }

    if (character === "," && !inQuotes && angleDepth === 0) {
      const address = current.trim();
      if (address) addresses.push(address);
      current = "";
      continue;
    }

    current += character;
  }

  const finalAddress = current.trim();
  if (finalAddress) addresses.push(finalAddress);

  return addresses;
}

export function dedupeAddressHeader(values: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const value of values) {
    const normalizedEmail = extractEmail(value).trim().toLowerCase();
    if (!normalizedEmail || seen.has(normalizedEmail)) continue;
    seen.add(normalizedEmail);
    unique.push(value.trim());
  }

  return unique;
}

export function normalizeAddressHeader(value: string): string {
  return dedupeAddressHeader(splitAddressHeader(value)).join(", ");
}

export function parseAddressHeader(value: string): ParsedEmailAddress[] {
  return dedupeAddressHeader(splitAddressHeader(value))
    .map((raw) => ({
      raw,
      email: extractEmail(raw),
      displayName: extractDisplayName(raw),
    }))
    .filter((address) => Boolean(address.email));
}
