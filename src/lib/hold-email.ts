import type { MeetingMode, ProposedTime } from "@/lib/types";

const ALLOWED_DURATIONS = new Set([30, 45, 60]);

export class HoldEmailValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HoldEmailValidationError";
  }
}

export function normalizeBookingLink(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new HoldEmailValidationError(
      "Add your calendar link so the email can offer it when none of the three times work"
    );
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new HoldEmailValidationError("Enter a valid calendar link");
  }

  if (!url.hostname || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new HoldEmailValidationError("Enter a valid http or https calendar link");
  }

  return url.toString();
}

function durationLabel(durationMinutes: number): string {
  if (durationMinutes === 60) return "one-hour";
  return `${durationMinutes}-minute`;
}

function formatOption(slot: ProposedTime, timeZone: string): string {
  const start = new Date(slot.start);
  const end = new Date(slot.end);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    end.getTime() <= start.getTime()
  ) {
    throw new HoldEmailValidationError("Every proposed time needs a valid start and end");
  }

  const date = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(start);
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });

  return `• ${date} from ${clock.format(start)} to ${clock.format(end)} ET`;
}

export function buildHoldEmailDraft(options: {
  prospectName: string;
  slots: ProposedTime[];
  durationMinutes: number;
  bookingLink: string;
  senderName: string;
  timeZone?: string;
  meetingMode?: MeetingMode;
}): string {
  const prospectName = options.prospectName.trim();
  if (!prospectName) {
    throw new HoldEmailValidationError("Enter the person's name");
  }
  if (!ALLOWED_DURATIONS.has(options.durationMinutes)) {
    throw new HoldEmailValidationError("Choose a 30, 45, or 60 minute meeting");
  }
  if (options.slots.length !== 3) {
    throw new HoldEmailValidationError("Exactly three dates and times are required");
  }

  const timeZone = options.timeZone ?? "America/New_York";
  const bookingLink = normalizeBookingLink(options.bookingLink);
  const greetingName = prospectName.split(/\s+/)[0];
  const senderName = options.senderName.trim() || "Your Name";
  const meetingMode = options.meetingMode ?? "zoom";
  const proposedOptions = options.slots
    .map((slot) => formatOption(slot, timeZone))
    .join("\n");

  return [
    `Hi ${greetingName},`,
    "",
    `I'd love to find a time for us to meet${meetingMode === "in_person" ? " in person" : ""}. Here are three ${durationLabel(options.durationMinutes)} options that work for me:`,
    "",
    proposedOptions,
    "",
    "Please let me know which option works best for you.",
    "",
    "If none of these work for you, you can select a time to meet using my calendar link below:",
    bookingLink,
    "",
    "Best,",
    senderName,
  ].join("\n");
}
