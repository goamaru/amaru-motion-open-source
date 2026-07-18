"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  PanelRight,
  Plus,
  Video,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { CalendarEvent, MeetingProvider } from "@/lib/types";
import { getLedgerEventColor } from "@/lib/command-view-helpers";
import { getInitials } from "@/lib/email-inbox-helpers";
import { cn } from "@/lib/utils";

type CalendarView = "day" | "week" | "month";
type RecurrenceOption = "none" | "daily" | "weekly" | "monthly" | "custom";

interface DetailFormState {
  summary: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  isAllDay: boolean;
  attendees: string;
  location: string;
  description: string;
  recurrence: RecurrenceOption;
  timeZone: string;
  meetingProvider: MeetingProvider;
}

interface AddressSuggestion {
  placeId: string;
  text: string;
  mainText: string;
  secondaryText: string;
}

interface PositionedTimedEvent {
  event: CalendarEvent;
  column: number;
  totalColumns: number;
}

/* ─── Constants ──────────────────────────────── */

const QUARTER_HEIGHT = 18;
const HOUR_HEIGHT = QUARTER_HEIGHT * 4;
const START_HOUR = 7;
const END_HOUR = 21;
const WEEK_HOUR_HEIGHT = 48; // Compact rows for week view
const TIME_OPTIONS = Array.from({ length: 96 }, (_, index) => {
  const hour = Math.floor(index / 4);
  const minute = (index % 4) * 15;
  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;

  return {
    value: `${padNumber(hour)}:${padNumber(minute)}`,
    label: `${displayHour}:${padNumber(minute)} ${suffix}`,
  };
});

/* Event colour lives in src/lib/command-view-helpers.ts (getLedgerEventColor):
   Google's colorId is remapped onto the Ledger palette, so the user's colour
   choice survives without punching a saturated purple hole through the day. */

/* ─── Helpers ────────────────────────────────── */

function formatHour(hour: number): string {
  const suffix = hour >= 12 ? "PM" : "AM";
  const h = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
  return `${h}:00 ${suffix}`;
}

function formatHourShort(hour: number): string {
  const h = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
  return `${h}${hour >= 12 ? "p" : "a"}`;
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function parseAttendees(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[,\n;]/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

function getBrowserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
}

function padNumber(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())}`;
}

function isDateOnlyValue(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toDateInputValue(value: string): string {
  if (isDateOnlyValue(value)) {
    return value.slice(0, 10);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return formatDateInputValue(date);
}

function toTimeInputValue(value: string): string {
  if (isDateOnlyValue(value)) {
    return "09:00";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "09:00";
  return `${padNumber(date.getHours())}:${padNumber(date.getMinutes())}`;
}

function addDays(dateString: string, days: number): string {
  const [year, month, day] = dateString.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  return formatDateInputValue(date);
}

function toInclusiveAllDayEnd(endValue: string): string {
  const endDate = isDateOnlyValue(endValue) ? endValue : toDateInputValue(endValue);
  return addDays(endDate, -1);
}

function toExclusiveAllDayEnd(endDate: string): string {
  return addDays(endDate, 1);
}

function combineDateAndTime(date: string, time: string): string {
  return new Date(`${date}T${time || "09:00"}`).toISOString();
}

function normalizeRecurrence(recurrence?: string[]): RecurrenceOption {
  if (!recurrence || recurrence.length === 0) return "none";

  const normalized = recurrence.map((rule) => rule.toUpperCase());
  if (normalized.length === 1 && normalized[0].includes("FREQ=DAILY")) return "daily";
  if (normalized.length === 1 && normalized[0].includes("FREQ=WEEKLY")) return "weekly";
  if (normalized.length === 1 && normalized[0].includes("FREQ=MONTHLY")) return "monthly";

  return "custom";
}

function recurrenceToRules(
  recurrence: RecurrenceOption,
  fallback: string[] = []
): string[] {
  if (recurrence === "none") return [];
  if (recurrence === "daily") return ["RRULE:FREQ=DAILY"];
  if (recurrence === "weekly") return ["RRULE:FREQ=WEEKLY"];
  if (recurrence === "monthly") return ["RRULE:FREQ=MONTHLY"];
  return fallback;
}

function createEmptyDetailForm(
  meetingProvider: MeetingProvider,
  timeZone = getBrowserTimeZone()
): DetailFormState {
  return {
    summary: "",
    startDate: "",
    startTime: "09:00",
    endDate: "",
    endTime: "09:30",
    isAllDay: false,
    attendees: "",
    location: "",
    description: "",
    recurrence: "none",
    timeZone,
    meetingProvider,
  };
}

function getDefaultEventWindow(baseDate: Date): { start: Date; end: Date } {
  const today = new Date();
  let start: Date;

  if (isSameDay(baseDate, today)) {
    start = new Date();
    start.setSeconds(0, 0);
    const roundedMinutes = start.getMinutes() <= 30 ? 30 : 60;
    start.setMinutes(roundedMinutes, 0, 0);
    if (start.getHours() < 8) {
      start.setHours(9, 0, 0, 0);
    }
    if (start.getHours() >= 18) {
      start = new Date(baseDate);
      start.setHours(9, 0, 0, 0);
    }
  } else {
    start = new Date(baseDate);
    start.setHours(9, 0, 0, 0);
  }

  return {
    start,
    end: new Date(start.getTime() + 30 * 60 * 1000),
  };
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function getEventDurationMinutes(event: CalendarEvent): number {
  const durationMs = new Date(event.end).getTime() - new Date(event.start).getTime();
  return Math.max(15, Math.round(durationMs / (1000 * 60)));
}

function getSnappedStartMinutes(offsetY: number, hourHeight: number, durationMinutes = 30): number {
  const totalMinutes = START_HOUR * 60 + (offsetY / hourHeight) * 60;
  const snappedMinutes = Math.round(totalMinutes / 15) * 15;
  const latestVisibleStart = Math.max(START_HOUR * 60, END_HOUR * 60 - durationMinutes);
  return clampNumber(snappedMinutes, START_HOUR * 60, latestVisibleStart);
}

function createTimedWindowFromDay(
  day: Date,
  startMinutes: number,
  durationMinutes = 30
): { start: Date; end: Date } {
  const start = new Date(day);
  start.setHours(Math.floor(startMinutes / 60), startMinutes % 60, 0, 0);
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  return { start, end };
}

function getMeetingLink(event: CalendarEvent): string | undefined {
  if (event.conferenceLink) return event.conferenceLink;
  if (event.hangoutLink) return event.hangoutLink;
  if (event.location && /^https?:\/\//i.test(event.location.trim())) {
    return event.location.trim();
  }
  return undefined;
}

function getEventPosition(event: CalendarEvent, hourHeight: number, startHour: number) {
  const start = new Date(event.start);
  const end = new Date(event.end);
  const startH = start.getHours() + start.getMinutes() / 60;
  const endH = end.getHours() + end.getMinutes() / 60;
  const top = (startH - startHour) * hourHeight;
  const height = (endH - startH) * hourHeight;
  return { top: Math.max(0, top), height: Math.max(hourHeight / 2, height) };
}

function getCurrentTimePosition(hourHeight: number, startHour: number): number | null {
  const now = new Date();
  const totalMinutes = now.getHours() * 60 + now.getMinutes();
  const snapped = Math.round(totalMinutes / 15) * 15;
  const snappedHour = snapped / 60;
  if (snappedHour < startHour || snappedHour > END_HOUR) return null;
  return (snappedHour - startHour) * hourHeight;
}

function formatCurrentTime(): string {
  return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function formatEventTime(start: string, end: string): string {
  const fmt = (d: string) =>
    new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${fmt(start)}  -  ${fmt(end)}`;
}

function formatMonthEventTime(start: string): string {
  return new Date(start).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The event the day is "on": the one running now, else the one next up. */
function getFocusEventId(
  events: CalendarEvent[],
  day: Date,
  now: Date
): string | null {
  if (!isSameDay(day, now)) return null;

  const timed = events
    .filter((event) => !event.isAllDay && eventOccursOnDay(event, day))
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const t = now.getTime();
  const current = timed.find(
    (event) =>
      new Date(event.start).getTime() <= t && t < new Date(event.end).getTime()
  );
  if (current) return current.id;

  return timed.find((event) => new Date(event.start).getTime() > t)?.id ?? null;
}

/** The line under an event's title: its notes, else where it is. */
function getEventNote(event: CalendarEvent): string {
  if (event.description) return stripHtml(event.description);
  if (event.location && !/^https?:\/\//i.test(event.location.trim())) {
    return event.location.trim();
  }
  return "";
}

function layoutTimedEventCluster(events: CalendarEvent[]): PositionedTimedEvent[] {
  const columnEndTimes: number[] = [];
  const positioned: Array<{ event: CalendarEvent; column: number }> = [];
  let maxColumns = 0;

  for (const event of events) {
    const start = new Date(event.start).getTime();
    const end = new Date(event.end).getTime();
    let column = columnEndTimes.findIndex((columnEnd) => columnEnd <= start);

    if (column === -1) {
      column = columnEndTimes.length;
      columnEndTimes.push(end);
    } else {
      columnEndTimes[column] = end;
    }

    maxColumns = Math.max(maxColumns, columnEndTimes.length);
    positioned.push({ event, column });
  }

  return positioned.map(({ event, column }) => ({
    event,
    column,
    totalColumns: maxColumns,
  }));
}

function layoutTimedEvents(events: CalendarEvent[]): PositionedTimedEvent[] {
  if (events.length === 0) return [];

  const sorted = [...events].sort((left, right) => {
    const startDiff = new Date(left.start).getTime() - new Date(right.start).getTime();
    if (startDiff !== 0) return startDiff;
    return new Date(right.end).getTime() - new Date(left.end).getTime();
  });

  const positioned: PositionedTimedEvent[] = [];
  let cluster: CalendarEvent[] = [];
  let clusterEnd = -1;

  function flushCluster() {
    if (cluster.length === 0) return;
    positioned.push(...layoutTimedEventCluster(cluster));
    cluster = [];
    clusterEnd = -1;
  }

  for (const event of sorted) {
    const start = new Date(event.start).getTime();
    const end = new Date(event.end).getTime();

    if (cluster.length === 0 || start < clusterEnd) {
      cluster.push(event);
      clusterEnd = Math.max(clusterEnd, end);
      continue;
    }

    flushCluster();
    cluster = [event];
    clusterEnd = end;
  }

  flushCluster();
  return positioned;
}

function isSameDay(d1: Date, d2: Date): boolean {
  return d1.getFullYear() === d2.getFullYear() &&
    d1.getMonth() === d2.getMonth() &&
    d1.getDate() === d2.getDate();
}

function eventOccursOnDay(event: CalendarEvent, day: Date): boolean {
  const dayKey = formatDateInputValue(day);

  if (event.isAllDay) {
    const startKey = event.start.slice(0, 10);
    const endKey = event.end.slice(0, 10);
    return dayKey >= startKey && dayKey < endKey;
  }

  return toDateInputValue(event.start) === dayKey;
}

function getWeekStart(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay(); // 0=Sun
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
}

function getMonthStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function getWeekDays(weekStart: Date): Date[] {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    return d;
  });
}

function getMonthGrid(date: Date): Date[][] {
  const first = getMonthStart(date);
  const startDay = first.getDay(); // 0=Sun
  const gridStart = new Date(first);
  gridStart.setDate(gridStart.getDate() - startDay);

  const weeks: Date[][] = [];
  const current = new Date(gridStart);
  for (let w = 0; w < 6; w++) {
    const week: Date[] = [];
    for (let d = 0; d < 7; d++) {
      week.push(new Date(current));
      current.setDate(current.getDate() + 1);
    }
    weeks.push(week);
  }
  return weeks;
}

function formatDateRange(view: CalendarView, date: Date): string {
  if (view === "day") {
    return date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  }
  if (view === "week") {
    const start = getWeekStart(date);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `${fmt(start)} — ${fmt(end)}`;
  }
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/* ─── Date Range for API ─────────────────────── */

function getDateRange(view: CalendarView, date: Date): { start: Date; end: Date } {
  if (view === "day") {
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
  }
  if (view === "week") {
    const start = getWeekStart(date);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return { start, end };
  }
  // month — include overflow days
  const first = getMonthStart(date);
  const start = new Date(first);
  start.setDate(start.getDate() - first.getDay());
  const end = new Date(start);
  end.setDate(end.getDate() + 42);
  return { start, end };
}

function navigateDate(view: CalendarView, date: Date, direction: -1 | 1): Date {
  const d = new Date(date);
  if (view === "day") d.setDate(d.getDate() + direction);
  else if (view === "week") d.setDate(d.getDate() + direction * 7);
  else d.setMonth(d.getMonth() + direction);
  return d;
}

/* ─── Component ──────────────────────────────── */

export function CommandView({
  railCollapsed = false,
  onToggleRail,
}: {
  /** The Tasks/Projects rail is summoned, not parked — closed by default. */
  railCollapsed?: boolean;
  onToggleRail?: () => void;
} = {}) {
  const [view, setView] = useState<CalendarView>("day");
  const [currentDate, setCurrentDate] = useState(new Date());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [currentTimeY, setCurrentTimeY] = useState<number | null>(null);
  const [currentTimeLabel, setCurrentTimeLabel] = useState("");
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [zoomConfigured, setZoomConfigured] = useState(false);
  const [placesConfigured, setPlacesConfigured] = useState(false);
  const [detailForm, setDetailForm] = useState<DetailFormState>(() => createEmptyDetailForm("none"));
  const [rawRecurrence, setRawRecurrence] = useState<string[]>([]);
  const [addressSuggestions, setAddressSuggestions] = useState<AddressSuggestion[]>([]);
  const [addressLoading, setAddressLoading] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [locationFocused, setLocationFocused] = useState(false);

  // Drag-to-reschedule state
  const [dragState, setDragState] = useState<{ eventId: string; top: number } | null>(null);
  const dragTopRef = useRef(0);
  const suppressOpenEventRef = useRef<string | null>(null);

  // A calendar that quietly shows an empty day when the fetch failed is worse
  // than useless — it reads as "you have nothing on". Surface every failure.
  const fetchEvents = useCallback(async (v: CalendarView, d: Date) => {
    setEventsLoading(true);
    try {
      const { start, end } = getDateRange(v, d);
      const url = `/api/calendar/events?start=${start.toISOString()}&end=${end.toISOString()}`;
      const res = await fetch(url);
      const data = await res.json().catch(() => null);

      if (!res.ok) {
        throw new Error(data?.error ?? `Failed to load the calendar (${res.status})`);
      }

      setEvents(Array.isArray(data) ? data : []);
      setEventsError(null);
    } catch (error) {
      setEventsError(
        error instanceof Error ? error.message : "Failed to load the calendar"
      );
    } finally {
      setEventsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEvents(view, currentDate);
  }, [view, currentDate, fetchEvents]);

  useEffect(() => {
    let cancelled = false;

    async function loadIntegrationState() {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const data = await res.json() as Record<string, Array<{ key: string; value: string }>>;
        const zoomSettings = new Map((data.zoom ?? []).map((item) => [item.key, item.value]));
        const googleMapsSettings = new Map((data.google_maps ?? []).map((item) => [item.key, item.value]));
        const configured = [
          "zoom_account_id",
          "zoom_client_id",
          "zoom_client_secret",
        ].every((key) => (zoomSettings.get(key) ?? "").trim().length > 0);
        const hasPlacesKey = (googleMapsSettings.get("google_places_api_key") ?? "").trim().length > 0;

        if (!cancelled) {
          setZoomConfigured(configured);
          setPlacesConfigured(hasPlacesKey);
        }
      } catch {
        // Non-critical
      }
    }

    loadIntegrationState();

    return () => {
      cancelled = true;
    };
  }, []);

  function syncDetailForm(event: CalendarEvent) {
    setRawRecurrence(event.recurrence ?? []);
    setDetailForm({
      summary: event.summary ?? "",
      startDate: toDateInputValue(event.start),
      startTime: toTimeInputValue(event.start),
      endDate: event.isAllDay ? toInclusiveAllDayEnd(event.end) : toDateInputValue(event.end),
      endTime: toTimeInputValue(event.end),
      isAllDay: Boolean(event.isAllDay),
      attendees: (event.attendees ?? []).join(", "),
      location: event.location ?? "",
      description: event.description ?? "",
      recurrence: normalizeRecurrence(event.recurrence),
      timeZone: event.timeZone ?? getBrowserTimeZone(),
      meetingProvider: event.isAllDay
        ? "none"
        : event.meetingProvider ?? (zoomConfigured ? "zoom" : "none"),
    });
  }

  useEffect(() => {
    if (!detailOpen || !selectedEvent || !locationFocused) {
      setAddressSuggestions([]);
      setAddressLoading(false);
      setAddressError(null);
      return;
    }

    const query = detailForm.location.trim();
    if (query.length < 3 || /^https?:\/\//i.test(query)) {
      setAddressSuggestions([]);
      setAddressLoading(false);
      setAddressError(null);
      return;
    }

    if (!placesConfigured) {
      setAddressSuggestions([]);
      setAddressLoading(false);
      setAddressError("Add a Google Places API key in Settings to enable address autocomplete.");
      return;
    }

    let cancelled = false;
    const timeout = window.setTimeout(async () => {
      setAddressLoading(true);
      setAddressError(null);

      try {
        const res = await fetch("/api/places/autocomplete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ input: query }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error ?? "Failed to load address suggestions");
        }

        if (!cancelled) {
          setAddressSuggestions(data.suggestions ?? []);
        }
      } catch (error) {
        if (!cancelled) {
          setAddressSuggestions([]);
          setAddressError(error instanceof Error ? error.message : "Failed to load address suggestions");
        }
      } finally {
        if (!cancelled) {
          setAddressLoading(false);
        }
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [detailOpen, selectedEvent, locationFocused, detailForm.location, placesConfigured]);

  // Current time indicator
  useEffect(() => {
    function tick() {
      setCurrentTimeY(getCurrentTimePosition(
        view === "week" ? WEEK_HOUR_HEIGHT : HOUR_HEIGHT,
        START_HOUR
      ));
      setCurrentTimeLabel(formatCurrentTime());
    }
    tick();
    const interval = setInterval(tick, 15_000);
    return () => clearInterval(interval);
  }, [view]);

  const today = new Date();
  const hours = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);

  function goToday() {
    setCurrentDate(new Date());
  }

  function openDraftEvent(start: Date, end: Date) {
    const defaultMeetingProvider = zoomConfigured ? "zoom" : "none";
    const draftEvent: CalendarEvent = {
      id: "",
      summary: "",
      description: "",
      start: start.toISOString(),
      end: end.toISOString(),
      attendees: [],
      location: "",
      isAllDay: false,
      recurrence: [],
      timeZone: getBrowserTimeZone(),
      meetingProvider: defaultMeetingProvider,
    };

    setCreatingEvent(true);
    setSelectedEvent(draftEvent);
    syncDetailForm(draftEvent);
    setRawRecurrence([]);
    setLocationFocused(false);
    setAddressSuggestions([]);
    setAddressError(null);
    setDetailError(null);
    setDetailLoading(false);
    setDetailOpen(true);
  }

  function startCreateEvent() {
    const window = getDefaultEventWindow(currentDate);
    openDraftEvent(window.start, window.end);
  }

  function startCreateEventAt(start: Date, end: Date) {
    openDraftEvent(start, end);
  }

  async function openEventDetails(eventId: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    setCreatingEvent(false);
    setLocationFocused(false);
    setAddressSuggestions([]);
    setAddressError(null);

    try {
      const res = await fetch(`/api/calendar/events/${eventId}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to load event");
      }
      setSelectedEvent(data);
      syncDetailForm(data);
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Failed to load event");
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleSaveEvent() {
    if (!selectedEvent || detailSaving) return;
    if (
      !detailForm.summary.trim() ||
      !detailForm.startDate ||
      !detailForm.endDate ||
      (!detailForm.isAllDay && (!detailForm.startTime || !detailForm.endTime))
    ) {
      setDetailError("Title, start, and end are required.");
      return;
    }

    const payloadTiming = detailForm.isAllDay
      ? {
          start: detailForm.startDate,
          end: toExclusiveAllDayEnd(detailForm.endDate),
        }
      : {
          start: combineDateAndTime(detailForm.startDate, detailForm.startTime),
          end: combineDateAndTime(detailForm.endDate, detailForm.endTime),
        };

    if (detailForm.isAllDay) {
      if (payloadTiming.end <= payloadTiming.start) {
        setDetailError("All-day events must end on or after the start date.");
        return;
      }
    } else {
      const start = new Date(payloadTiming.start);
      const end = new Date(payloadTiming.end);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        setDetailError("End time must be after the start time.");
        return;
      }
    }

    setDetailSaving(true);
    setDetailError(null);

    try {
      const isNewEvent = !selectedEvent.id;
      const res = await fetch(isNewEvent ? "/api/calendar/events" : `/api/calendar/events/${selectedEvent.id}`, {
        method: isNewEvent ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: detailForm.summary.trim(),
          start: payloadTiming.start,
          end: payloadTiming.end,
          isAllDay: detailForm.isAllDay,
          timeZone: detailForm.timeZone,
          attendees: parseAttendees(detailForm.attendees),
          location: detailForm.location.trim(),
          description: detailForm.description.trim(),
          recurrence: recurrenceToRules(detailForm.recurrence, rawRecurrence),
          meetingProvider: detailForm.isAllDay ? "none" : detailForm.meetingProvider,
          addGoogleMeet: !detailForm.isAllDay && detailForm.meetingProvider === "google-meet",
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to save event");
      }

      await fetchEvents(view, currentDate);
      if (isNewEvent) {
        setSelectedEvent(data);
        setDetailOpen(false);
        setCreatingEvent(false);
        setLocationFocused(false);
        setAddressSuggestions([]);
        setAddressError(null);
      } else {
        setSelectedEvent(data);
        setCreatingEvent(false);
        syncDetailForm(data);
      }
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Failed to save event");
    } finally {
      setDetailSaving(false);
    }
  }

  async function handleDeleteEvent() {
    if (!selectedEvent?.id || detailSaving) return;
    const confirmed = window.confirm(`Delete "${selectedEvent.summary}" from Google Calendar?`);
    if (!confirmed) return;

    setDetailSaving(true);
    setDetailError(null);

    try {
      const res = await fetch(`/api/calendar/events/${selectedEvent.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to delete event");
      }

      setDetailOpen(false);
      setSelectedEvent(null);
      setCreatingEvent(false);
      await fetchEvents(view, currentDate);
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Failed to delete event");
    } finally {
      setDetailSaving(false);
    }
  }

  /* ─── Drag-to-reschedule ───────────────────── */

  function handleDragStart(e: React.PointerEvent, event: CalendarEvent, hourHeight: number) {
    if (e.button !== 0) return;
    const { top } = getEventPosition(event, hourHeight, START_HOUR);
    const startMouseY = e.clientY;
    const startTop = top;
    const durationMinutes = getEventDurationMinutes(event);
    const maxTop = Math.max(0, ((END_HOUR - START_HOUR) * 60 - durationMinutes) / 60 * hourHeight);
    let didDrag = false;
    dragTopRef.current = top;

    function onMove(ev: PointerEvent) {
      const offset = ev.clientY - startMouseY;
      if (!didDrag && Math.abs(offset) < 4) {
        return;
      }
      if (!didDrag) {
        didDrag = true;
        document.body.style.userSelect = "none";
      }
      const rawTop = startTop + offset;
      const snapped = Math.round(rawTop / QUARTER_HEIGHT) * QUARTER_HEIGHT;
      const clamped = Math.max(0, Math.min(snapped, maxTop));
      dragTopRef.current = clamped;
      setDragState({ eventId: event.id, top: clamped });
    }

    function onUp() {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = "";
      if (didDrag) {
        suppressOpenEventRef.current = event.id;
        handleEventDrop(event, dragTopRef.current, hourHeight);
      } else {
        setDragState(null);
      }
    }

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  }

  async function handleEventDrop(event: CalendarEvent, newTopPx: number, hourHeight: number) {
    const hoursFromStart = newTopPx / hourHeight;
    const totalMinutes = (START_HOUR + hoursFromStart) * 60;
    const durationMinutes = getEventDurationMinutes(event);
    const snappedMinutes = Math.round(totalMinutes / 15) * 15;
    const boundedMinutes = clampNumber(
      snappedMinutes,
      START_HOUR * 60,
      Math.max(START_HOUR * 60, END_HOUR * 60 - durationMinutes)
    );
    const newHour = Math.floor(boundedMinutes / 60);
    const newMinute = boundedMinutes % 60;

    const durationMs = new Date(event.end).getTime() - new Date(event.start).getTime();
    const baseDate = new Date(event.start);
    const newStart = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), newHour, newMinute, 0, 0);
    const newEnd = new Date(newStart.getTime() + durationMs);

    // Optimistic update
    setEvents(prev => prev.map(e =>
      e.id === event.id
        ? { ...e, start: newStart.toISOString(), end: newEnd.toISOString() }
        : e
    ));
    if (selectedEvent?.id === event.id) {
      const nextSelected = { ...selectedEvent, start: newStart.toISOString(), end: newEnd.toISOString() };
      setSelectedEvent(nextSelected);
      syncDetailForm(nextSelected);
    }
    setDragState(null);

    try {
      const res = await fetch(`/api/calendar/events/${event.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start: newStart.toISOString(), end: newEnd.toISOString() }),
      });
      if (!res.ok) throw new Error("Failed to move the event");
      const data: CalendarEvent = await res.json();
      setEvents(prev => prev.map(e => (e.id === data.id ? data : e)));
      setEventsError(null);
      if (selectedEvent?.id === data.id) {
        setSelectedEvent(data);
        syncDetailForm(data);
      }
    } catch (error) {
      // The optimistic move above already lied to the user — say so, then
      // reload so the grid snaps back to what Google actually has.
      setEventsError(
        error instanceof Error ? error.message : "Failed to move the event"
      );
      fetchEvents(view, currentDate);
    }
  }

  function handleEventClick(eventId: string) {
    if (suppressOpenEventRef.current === eventId) {
      suppressOpenEventRef.current = null;
      return;
    }
    openEventDetails(eventId);
  }

  function handleDetailOpenChange(open: boolean) {
    setDetailOpen(open);
    if (!open) {
      setDetailError(null);
      setCreatingEvent(false);
      setLocationFocused(false);
      setAddressSuggestions([]);
      setAddressError(null);
    }
  }

  function renderEventEditorContent() {
    const meetingLink = selectedEvent ? getMeetingLink(selectedEvent) : undefined;

    if (detailLoading) {
      return (
        <div className="flex items-center gap-2 py-6 text-[12px] text-[rgba(255,255,255,0.35)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading event details...
        </div>
      );
    }

    if (!selectedEvent) {
      return (
        <p className="py-6 text-[12px] text-[rgba(255,255,255,0.35)]">
          Select an event to load its details.
        </p>
      );
    }

    return (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">TITLE</label>
          <Input
            value={detailForm.summary}
            onChange={(e) => setDetailForm((prev) => ({ ...prev, summary: e.target.value }))}
            placeholder="Add title"
            className="h-10 rounded-xl border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[13px] text-[rgba(255,255,255,0.82)]"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">START DATE</label>
            <Input
              type="date"
              value={detailForm.startDate}
              onChange={(e) => setDetailForm((prev) => ({ ...prev, startDate: e.target.value }))}
              className="h-10 rounded-xl border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[13px] text-[rgba(255,255,255,0.82)] [color-scheme:dark]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">END DATE</label>
            <Input
              type="date"
              value={detailForm.endDate}
              onChange={(e) => setDetailForm((prev) => ({ ...prev, endDate: e.target.value }))}
              className="h-10 rounded-xl border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[13px] text-[rgba(255,255,255,0.82)] [color-scheme:dark]"
            />
          </div>
        </div>

        {!detailForm.isAllDay && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">START TIME</label>
              <select
                value={detailForm.startTime}
                onChange={(e) => setDetailForm((prev) => ({ ...prev, startTime: e.target.value }))}
                className="h-10 w-full rounded-xl border border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] px-3 text-[13px] text-[rgba(255,255,255,0.82)] outline-none"
              >
                {TIME_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">END TIME</label>
              <select
                value={detailForm.endTime}
                onChange={(e) => setDetailForm((prev) => ({ ...prev, endTime: e.target.value }))}
                className="h-10 w-full rounded-xl border border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] px-3 text-[13px] text-[rgba(255,255,255,0.82)] outline-none"
              >
                {TIME_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] px-3 py-3">
          <label className="flex items-center gap-2 text-[12px] text-[rgba(255,255,255,0.68)]">
            <Checkbox
              checked={detailForm.isAllDay}
              onCheckedChange={(checked) => {
                const isAllDay = Boolean(checked);
                setDetailForm((prev) => ({
                  ...prev,
                  isAllDay,
                  endDate: prev.endDate || prev.startDate,
                  meetingProvider: isAllDay
                    ? "none"
                    : prev.meetingProvider === "none" && zoomConfigured
                      ? "zoom"
                      : prev.meetingProvider,
                }));
              }}
            />
            All day
          </label>
          <span className="text-[11px] text-[rgba(255,255,255,0.38)]">
            Time zone: {detailForm.timeZone}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">REPEAT</label>
            <select
              value={detailForm.recurrence}
              onChange={(e) => setDetailForm((prev) => ({
                ...prev,
                recurrence: e.target.value as RecurrenceOption,
              }))}
              className="h-10 w-full rounded-xl border border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] px-3 text-[13px] text-[rgba(255,255,255,0.82)] outline-none"
            >
              <option value="none">Does not repeat</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="custom">Keep existing custom rule</option>
            </select>
            {detailForm.recurrence === "custom" && rawRecurrence.length === 0 && (
              <p className="text-[11px] text-[rgba(255,255,255,0.38)]">
                No custom rule is stored yet, so this will save as a one-off event.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">VIDEO CONFERENCING</label>
            <select
              value={detailForm.isAllDay ? "none" : detailForm.meetingProvider}
              disabled={detailForm.isAllDay}
              onChange={(e) => setDetailForm((prev) => ({
                ...prev,
                meetingProvider: e.target.value as MeetingProvider,
              }))}
              className="h-10 w-full rounded-xl border border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] px-3 text-[13px] text-[rgba(255,255,255,0.82)] outline-none disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="none">No video call</option>
              <option value="zoom">Zoom</option>
              <option value="google-meet">Google Meet</option>
            </select>
          </div>
        </div>

        {!detailForm.isAllDay && detailForm.meetingProvider === "zoom" && (
          <div className="rounded-xl border border-[rgba(59,130,246,0.18)] bg-[rgba(59,130,246,0.08)] px-3 py-2 text-[11px] text-[rgba(191,219,254,0.82)]">
            {zoomConfigured ? (
              "A Zoom meeting will be created automatically and kept in sync when you change the event time."
            ) : (
              <>
                Zoom is not configured yet. Add your Zoom Account ID, Client ID, and Client Secret in{" "}
                <a href="/settings" className="underline underline-offset-2">
                  Settings
                </a>
                .
              </>
            )}
          </div>
        )}

        {!detailForm.isAllDay && detailForm.meetingProvider === "google-meet" && (
          <div className="rounded-xl border border-[rgba(220,38,38,0.18)] bg-[rgba(220,38,38,0.08)] px-3 py-2 text-[11px] text-[rgba(254,202,202,0.82)]">
            A Google Meet link will be attached when you save.
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">INVITEES</label>
          <Input
            value={detailForm.attendees}
            onChange={(e) => setDetailForm((prev) => ({ ...prev, attendees: e.target.value }))}
            placeholder="name@example.com, another@example.com"
            className="h-10 rounded-xl border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[13px] text-[rgba(255,255,255,0.82)]"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">LOCATION</label>
          <div className="relative">
            <Input
              value={detailForm.location}
              onFocus={() => setLocationFocused(true)}
              onBlur={() => {
                window.setTimeout(() => setLocationFocused(false), 120);
              }}
              onChange={(e) => {
                const value = e.target.value;
                setDetailForm((prev) => ({ ...prev, location: value }));
                setAddressError(null);
              }}
              placeholder="Conference room, address, or leave blank for virtual only"
              className="h-10 rounded-xl border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[13px] text-[rgba(255,255,255,0.82)]"
            />
            {locationFocused && detailForm.location.trim().length >= 3 && !/^https?:\/\//i.test(detailForm.location.trim()) && (
              <div className="absolute left-0 right-0 top-[calc(100%+8px)] z-30 overflow-hidden rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,14,0.98)] shadow-xl shadow-black/40">
                {addressLoading && (
                  <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-[rgba(255,255,255,0.45)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Looking up addresses...
                  </div>
                )}
                {!addressLoading && addressError && (
                  <div className="px-3 py-3 text-[12px] text-[rgba(252,165,165,0.92)]">
                    {addressError}
                  </div>
                )}
                {!addressLoading && !addressError && addressSuggestions.length === 0 && (
                  <div className="px-3 py-3 text-[12px] text-[rgba(255,255,255,0.40)]">
                    No address suggestions yet.
                  </div>
                )}
                {!addressLoading && !addressError && addressSuggestions.length > 0 && (
                  <div className="py-1">
                    {addressSuggestions.map((suggestion) => (
                      <button
                        key={suggestion.placeId || suggestion.text}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setDetailForm((prev) => ({
                            ...prev,
                            location: suggestion.text,
                          }));
                          setLocationFocused(false);
                          setAddressSuggestions([]);
                          setAddressError(null);
                        }}
                        className="flex w-full flex-col px-3 py-2 text-left transition-colors hover:bg-[rgba(255,255,255,0.05)]"
                      >
                        <span className="text-[12px] text-[rgba(255,255,255,0.78)]">
                          {suggestion.mainText || suggestion.text}
                        </span>
                        {suggestion.secondaryText && (
                          <span className="text-[11px] text-[rgba(255,255,255,0.38)]">
                            {suggestion.secondaryText}
                          </span>
                        )}
                      </button>
                    ))}
                    <div className="border-t border-[rgba(255,255,255,0.06)] px-3 py-2 text-[10px] tracking-[0.14em] text-[rgba(255,255,255,0.28)]">
                      GOOGLE PLACES
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          {meetingLink && (
            <div className="flex items-center gap-2 rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-3 py-2 text-[11px] text-[rgba(255,255,255,0.58)]">
              <span className="truncate">{meetingLink}</span>
              <button
                type="button"
                onClick={() => window.open(meetingLink, "_blank", "noopener,noreferrer")}
                className="ml-auto rounded-md p-1 text-[rgba(255,255,255,0.38)] transition-colors hover:text-[rgba(255,255,255,0.68)]"
                title="Open meeting link"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="text-[10px] tracking-[0.18em] text-[rgba(255,255,255,0.30)]">NOTES</label>
          <Textarea
            value={detailForm.description}
            onChange={(e) => setDetailForm((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="Agenda, context, call notes..."
            className="min-h-[140px] rounded-xl border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] px-3 py-2 text-[13px] text-[rgba(255,255,255,0.82)]"
          />
        </div>

        {detailError && (
          <div className="rounded-xl border border-[rgba(239,68,68,0.18)] bg-[rgba(239,68,68,0.08)] px-3 py-2 text-[12px] text-red-300">
            {detailError}
          </div>
        )}
      </div>
    );
  }

  function renderEventEditorFooter(mode: "dialog" | "sheet") {
    const containerClassName =
      mode === "dialog"
        ? "flex items-center justify-end gap-2 border-t border-[rgba(255,255,255,0.06)] px-5 py-4"
        : "border-t border-[rgba(255,255,255,0.06)] px-5 py-4";

    return (
      <div className={containerClassName}>
        {mode === "dialog" && (
          <Button
            type="button"
            variant="outline"
            className="border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[rgba(255,255,255,0.70)]"
            onClick={() => handleDetailOpenChange(false)}
            disabled={detailSaving}
          >
            Cancel
          </Button>
        )}
        {selectedEvent?.htmlLink && (
          <Button
            type="button"
            variant="outline"
            className="border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.03)] text-[rgba(255,255,255,0.70)]"
            onClick={() => window.open(selectedEvent.htmlLink, "_blank", "noopener,noreferrer")}
          >
            Open In Google Calendar
          </Button>
        )}
        {selectedEvent?.id && !creatingEvent && (
          <Button
            type="button"
            variant="outline"
            className="border-[rgba(239,68,68,0.20)] bg-[rgba(239,68,68,0.08)] text-red-300 hover:bg-[rgba(239,68,68,0.14)]"
            onClick={handleDeleteEvent}
            disabled={detailSaving}
          >
            Delete Event
          </Button>
        )}
        <Button
          type="button"
          onClick={handleSaveEvent}
          disabled={!selectedEvent || detailLoading || detailSaving}
          className="bg-[rgba(220,38,38,0.16)] text-[#fca5a5] hover:bg-[rgba(220,38,38,0.24)]"
        >
          {detailSaving ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Saving...
            </>
          ) : creatingEvent ? (
            "Save Event"
          ) : (
            "Save Changes"
          )}
        </Button>
      </div>
    );
  }

  const showDayTimeIndicator = view === "day" && isSameDay(currentDate, today) ? currentTimeY : null;
  const focusEventId = getFocusEventId(events, currentDate, today);

  return (
    <div className="cmd">
      {/* Header — mono kicker stacked above a Newsreader date */}
      <div className="cmd-head">
        <div className="cmd-head-l">
          <span className="cmd-kicker">
            COMMAND VIEW
            {/* Lives in the kicker, not above the grid, so a refetch on every
                ‹ Today › step doesn't shunt the whole day down and back. */}
            {eventsLoading && !eventsError && (
              <Loader2 className="cmd-kicker-spin animate-spin" aria-label="Loading the calendar" />
            )}
          </span>
          <span className="cmd-date">{formatDateRange(view, currentDate)}</span>
        </div>

        <div className="cmd-head-r">
          <button type="button" className="cmd-new" onClick={startCreateEvent}>
            <Plus />
            New event
          </button>

          <div className="cmd-nav">
            <button
              type="button"
              className="cmd-nav-btn"
              onClick={() => setCurrentDate(navigateDate(view, currentDate, -1))}
              aria-label="Previous"
            >
              <ChevronLeft />
            </button>
            <button type="button" className="cmd-today" onClick={goToday}>
              Today
            </button>
            <button
              type="button"
              className="cmd-nav-btn"
              onClick={() => setCurrentDate(navigateDate(view, currentDate, 1))}
              aria-label="Next"
            >
              <ChevronRight />
            </button>
          </div>

          <div className="cmd-seg">
            {(["day", "week", "month"] as CalendarView[]).map((v) => (
              <button
                key={v}
                type="button"
                className={cn(view === v && "active")}
                onClick={() => setView(v)}
                aria-pressed={view === v}
              >
                {v.charAt(0).toUpperCase() + v.slice(1)}
              </button>
            ))}
          </div>

          {/* The rail is summoned from here when it's closed */}
          {railCollapsed && onToggleRail && (
            <button
              type="button"
              className="cmd-icon-btn"
              onClick={onToggleRail}
              title="Show tasks"
              aria-label="Show tasks"
            >
              <PanelRight />
            </button>
          )}
        </div>
      </div>

      {/* Nothing fails silently: a failed or in-flight calendar load is visible */}
      {eventsError && (
        <div className="cmd-error" role="alert">
          <AlertCircle />
          <span>{eventsError}</span>
          <button type="button" onClick={() => fetchEvents(view, currentDate)}>
            Retry
          </button>
        </div>
      )}

      {/* Views */}
      {view === "day" && (
        <DayView
          events={events}
          currentDate={currentDate}
          hours={hours}
          currentTimeY={showDayTimeIndicator}
          currentTimeLabel={currentTimeLabel}
          dragState={dragState}
          focusEventId={focusEventId}
          loading={eventsLoading}
          onDragStart={(e, ev) => handleDragStart(e, ev, HOUR_HEIGHT)}
          onCreateAtSlot={startCreateEventAt}
          onOpenEvent={handleEventClick}
        />
      )}
      {view === "week" && (
        <WeekView
          events={events}
          hours={hours}
          currentDate={currentDate}
          currentTimeY={currentTimeY}
          today={today}
          dragState={dragState}
          onDragStart={(e, ev) => handleDragStart(e, ev, WEEK_HOUR_HEIGHT)}
          onCreateAtSlot={startCreateEventAt}
          onOpenEvent={handleEventClick}
        />
      )}
      {view === "month" && (
        <MonthView
          events={events}
          currentDate={currentDate}
          today={today}
          onOpenEvent={handleEventClick}
        />
      )}
      {view !== "day" && !eventsLoading && !eventsError && events.length === 0 && (
        <p className="cmd-note">No events in this range.</p>
      )}

      {creatingEvent ? (
        <Dialog open={detailOpen} onOpenChange={handleDetailOpenChange}>
          <DialogContent className="max-h-[min(860px,calc(100dvh-2rem))] w-[calc(100vw-2rem)] max-w-none gap-0 overflow-hidden rounded-[26px] border border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,14,0.96)] p-0 text-[rgba(255,255,255,0.82)] sm:w-[min(760px,calc(100vw-4rem))] sm:max-w-none">
            <DialogHeader className="border-b border-[rgba(255,255,255,0.06)] px-5 py-4">
              <DialogTitle className="text-[15px] font-light tracking-[0.18em] text-[rgba(255,255,255,0.68)]">
                NEW EVENT
              </DialogTitle>
              <DialogDescription className="text-[12px] text-[rgba(255,255,255,0.35)]">
                Quick-create an event from the selected time slot without leaving the calendar.
              </DialogDescription>
            </DialogHeader>
            <div className="flex-1 overflow-y-auto px-5 py-4">{renderEventEditorContent()}</div>
            {renderEventEditorFooter("dialog")}
          </DialogContent>
        </Dialog>
      ) : (
        <Sheet open={detailOpen} onOpenChange={handleDetailOpenChange}>
          <SheetContent side="right" className="w-full border-l border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,14,0.96)] p-0 text-[rgba(255,255,255,0.82)] sm:max-w-[420px]">
            <SheetHeader className="border-b border-[rgba(255,255,255,0.06)] px-5 py-4">
              <SheetTitle className="text-[15px] font-light tracking-[0.18em] text-[rgba(255,255,255,0.68)]">
                EVENT DETAILS
              </SheetTitle>
              <SheetDescription className="text-[12px] text-[rgba(255,255,255,0.35)]">
                Edit timing, guests, recurrence, location, and virtual meeting details in one place.
              </SheetDescription>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto px-5 py-4">{renderEventEditorContent()}</div>
            {renderEventEditorFooter("sheet")}
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
}

/* ─── Day View ───────────────────────────────── */

/**
 * An event as the source draws it: an airy row on the hour grid — a 2px
 * coloured tick, a very subtle tint of the same colour, an Inter title and a
 * Geist Mono time. Not a solid box. The event you're in gets the ember focus
 * treatment, which is the only saturated thing on the screen.
 */
function TimedEventCard({
  event,
  top,
  height,
  column,
  totalColumns,
  compact = false,
  isFocus = false,
  isDragging,
  onDragStart,
  onOpenEvent,
}: {
  event: CalendarEvent;
  top: number;
  height: number;
  column: number;
  totalColumns: number;
  compact?: boolean;
  isFocus?: boolean;
  isDragging: boolean;
  onDragStart: (e: React.PointerEvent, event: CalendarEvent) => void;
  onOpenEvent: (eventId: string) => void;
}) {
  const color = getLedgerEventColor(event);
  const meetingLink = getMeetingLink(event);
  const columnWidth = 100 / totalColumns;
  const left = column * columnWidth;

  const tall = !compact && height >= 72;
  const showSub = !compact && !tall && height >= 52;
  const showFoot = tall && height >= 96;

  const note = getEventNote(event);
  const attendees = event.attendees ?? [];
  const title = event.summary || "Untitled event";

  const openMeeting = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (meetingLink) window.open(meetingLink, "_blank", "noopener,noreferrer");
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(
        "cmd-evt",
        compact && "is-compact",
        tall && "is-tall",
        isFocus && "is-focus",
        isDragging && "is-dragging"
      )}
      style={
        {
          "--cmd-evc": color,
          top,
          height,
          minHeight: compact ? 18 : 34,
          left: `calc(${left}% + 2px)`,
          width: `calc(${columnWidth}% - 4px)`,
        } as React.CSSProperties
      }
      title={`${title}\n${formatEventTime(event.start, event.end)}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpenEvent(event.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenEvent(event.id);
        }
      }}
      onPointerDown={(e) => onDragStart(e, event)}
    >
      <div className="cmd-evt-head">
        <span className="cmd-evt-lead">
          {meetingLink && !compact && (
            <span className="cmd-evt-icon">
              <Video />
            </span>
          )}
          <span className="cmd-evt-title">{title}</span>
        </span>

        {!tall && (
          <span className="cmd-evt-time">
            {compact
              ? formatMonthEventTime(event.start)
              : formatEventTime(event.start, event.end)}
          </span>
        )}

        {meetingLink && !compact && (
          <button
            type="button"
            className="cmd-evt-btn"
            onClick={openMeeting}
            onPointerDown={(e) => e.stopPropagation()}
            title="Open meeting link"
            aria-label="Open meeting link"
          >
            <ArrowUpRight />
          </button>
        )}
      </div>

      {tall && (
        <div className="cmd-evt-time is-block">
          {formatEventTime(event.start, event.end)}
        </div>
      )}

      {showSub && note && <div className="cmd-evt-sub">{note}</div>}

      {showFoot && (note || attendees.length > 0) && (
        <div className="cmd-evt-foot">
          {attendees.length > 0 && (
            <span className="cmd-evt-av">{getInitials(attendees[0])}</span>
          )}
          {note && <span className="cmd-evt-note">{note}</span>}
          {attendees.length > 1 && (
            <span className="cmd-evt-chip">+{attendees.length - 1}</span>
          )}
        </div>
      )}
    </div>
  );
}

function DayView({
  events,
  currentDate,
  hours,
  currentTimeY,
  currentTimeLabel,
  dragState,
  focusEventId,
  loading,
  onDragStart,
  onCreateAtSlot,
  onOpenEvent,
}: {
  events: CalendarEvent[];
  currentDate: Date;
  hours: number[];
  currentTimeY: number | null;
  currentTimeLabel: string;
  dragState: { eventId: string; top: number } | null;
  focusEventId: string | null;
  loading: boolean;
  onDragStart: (e: React.PointerEvent, event: CalendarEvent) => void;
  onCreateAtSlot: (start: Date, end: Date) => void;
  onOpenEvent: (eventId: string) => void;
}) {
  const allDayEvents = events.filter((event) => event.isAllDay);
  const timedEvents = events.filter((event) => !event.isAllDay);
  const laidOutTimedEvents = layoutTimedEvents(timedEvents);

  return (
    <div className="cmd-sched scroll">
      {/* All-day — a hairline-seamed row, not a boxed card */}
      {allDayEvents.length > 0 && (
        <div className="cmd-allday">
          <div className="cmd-allday-label">All day</div>
          {allDayEvents.map((event) => (
            <button
              key={event.id}
              type="button"
              className="cmd-allday-row"
              style={{ "--cmd-evc": getLedgerEventColor(event) } as React.CSSProperties}
              onClick={() => onOpenEvent(event.id)}
            >
              <span className="t">{event.summary || "Untitled event"}</span>
              <span className="m">All day</span>
            </button>
          ))}
        </div>
      )}

      <div className="cmd-grid" style={{ height: hours.length * HOUR_HEIGHT }}>
        {hours.map((hour) => {
          const hourY = (hour - START_HOUR) * HOUR_HEIGHT;
          return (
            <div key={hour}>
              <div className="cmd-hour" style={{ top: hourY }}>
                <span>{formatHour(hour)}</span>
              </div>
              {[1, 2, 3].map((q) => (
                <div
                  key={`${hour}-${q}`}
                  className="cmd-quarter"
                  style={{ top: hourY + q * QUARTER_HEIGHT }}
                />
              ))}
            </div>
          );
        })}

        {/* Click anywhere on the day to draft an event there */}
        <div
          className="cmd-canvas"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const startMinutes = getSnappedStartMinutes(e.clientY - rect.top, HOUR_HEIGHT);
            const slot = createTimedWindowFromDay(currentDate, startMinutes);
            onCreateAtSlot(slot.start, slot.end);
          }}
        >
          {laidOutTimedEvents.map(({ event, column, totalColumns }) => {
            const pos = getEventPosition(event, HOUR_HEIGHT, START_HOUR);
            const isDragging = dragState?.eventId === event.id;

            return (
              <TimedEventCard
                key={event.id}
                event={event}
                top={isDragging ? dragState.top : pos.top}
                height={pos.height}
                column={column}
                totalColumns={totalColumns}
                isFocus={event.id === focusEventId}
                isDragging={isDragging}
                onDragStart={onDragStart}
                onOpenEvent={onOpenEvent}
              />
            );
          })}
        </div>

        {/* Now-line: ember dot + tapering rule + mono chip */}
        {currentTimeY != null && (
          <div className="cmd-now" style={{ top: currentTimeY }}>
            <span className="cmd-now-dot" />
            <span className="cmd-now-rule" />
            <span className="cmd-now-time">{currentTimeLabel}</span>
          </div>
        )}

        {!loading && timedEvents.length === 0 && (
          <div
            className="cmd-slot"
            style={{ top: HOUR_HEIGHT + 12, height: HOUR_HEIGHT - 20 }}
          >
            Available slot
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── Week View ──────────────────────────────── */

function WeekView({
  events,
  hours,
  currentDate,
  currentTimeY,
  today,
  dragState,
  onDragStart,
  onCreateAtSlot,
  onOpenEvent,
}: {
  events: CalendarEvent[];
  hours: number[];
  currentDate: Date;
  currentTimeY: number | null;
  today: Date;
  dragState: { eventId: string; top: number } | null;
  onDragStart: (e: React.PointerEvent, event: CalendarEvent) => void;
  onCreateAtSlot: (start: Date, end: Date) => void;
  onOpenEvent: (eventId: string) => void;
}) {
  const weekStart = getWeekStart(currentDate);
  const days = getWeekDays(weekStart);
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function eventsForDay(day: Date): CalendarEvent[] {
    return events.filter((e) => !e.isAllDay && eventOccursOnDay(e, day));
  }

  function allDayEventsForDay(day: Date): CalendarEvent[] {
    return events.filter((e) => e.isAllDay && eventOccursOnDay(e, day));
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Day headers */}
      <div className="cmd-week-head">
        <div className="cmd-week-gutter" />
        {days.map((day, i) => (
          <div key={i} className="cmd-week-day">
            <span className="d">{dayNames[i]}</span>
            <span className={cn("n", isSameDay(day, today) && "is-today")}>
              {day.getDate()}
            </span>
          </div>
        ))}
      </div>

      {/* All-day strip */}
      <div className="cmd-week-head">
        <div className="cmd-week-gutter cmd-allday-label" style={{ padding: "8px 8px 8px 0", textAlign: "right" }}>
          All
        </div>
        {days.map((day, i) => {
          const dayEvents = allDayEventsForDay(day);
          return (
            <div key={i} className="cmd-week-col" style={{ minHeight: 38, padding: "6px 4px" }}>
              {dayEvents.slice(0, 2).map((event) => (
                <button
                  key={event.id}
                  type="button"
                  className="cmd-chip"
                  style={{ "--cmd-evc": getLedgerEventColor(event), marginBottom: 3 } as React.CSSProperties}
                  onClick={() => onOpenEvent(event.id)}
                  title={event.summary}
                >
                  <span className="tx">{event.summary || "Untitled event"}</span>
                </button>
              ))}
              {dayEvents.length > 2 && (
                <p className="cmd-month-more">+{dayEvents.length - 2} more</p>
              )}
            </div>
          );
        })}
      </div>

      {/* Time grid */}
      <div className="relative flex-1 overflow-y-auto scroll">
        <div className="relative flex" style={{ height: hours.length * WEEK_HOUR_HEIGHT }}>
          <div className="cmd-week-gutter">
            {hours.map((hour) => (
              <span
                key={hour}
                style={{ top: (hour - START_HOUR) * WEEK_HOUR_HEIGHT - 5 }}
              >
                {formatHourShort(hour)}
              </span>
            ))}
          </div>

          {days.map((day, colIdx) => {
            const isToday = isSameDay(day, today);
            const dayEvents = eventsForDay(day);
            const laidOutEvents = layoutTimedEvents(dayEvents);

            return (
              <div
                key={colIdx}
                className={cn("cmd-week-col", isToday && "is-today")}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const startMinutes = getSnappedStartMinutes(e.clientY - rect.top, WEEK_HOUR_HEIGHT);
                  const slot = createTimedWindowFromDay(day, startMinutes);
                  onCreateAtSlot(slot.start, slot.end);
                }}
              >
                {hours.map((hour) => (
                  <div
                    key={hour}
                    className="cmd-hour"
                    style={{ top: (hour - START_HOUR) * WEEK_HOUR_HEIGHT }}
                  />
                ))}

                {isToday && currentTimeY != null && (
                  <div className="cmd-now" style={{ top: currentTimeY, left: 0, right: 0 }}>
                    <span className="cmd-now-dot" />
                    <span className="cmd-now-rule" />
                  </div>
                )}

                {laidOutEvents.map(({ event, column, totalColumns }) => {
                  const pos = getEventPosition(event, WEEK_HOUR_HEIGHT, START_HOUR);
                  const isDragging = dragState?.eventId === event.id;
                  return (
                    <TimedEventCard
                      key={event.id}
                      event={event}
                      top={isDragging ? dragState.top : pos.top}
                      height={pos.height}
                      column={column}
                      totalColumns={totalColumns}
                      compact
                      isDragging={isDragging}
                      onDragStart={onDragStart}
                      onOpenEvent={onOpenEvent}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ─── Month View ─────────────────────────────── */

function MonthView({
  events,
  currentDate,
  today,
  onOpenEvent,
}: {
  events: CalendarEvent[];
  currentDate: Date;
  today: Date;
  onOpenEvent: (eventId: string) => void;
}) {
  const grid = getMonthGrid(currentDate);
  const currentMonth = currentDate.getMonth();
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function eventsForDay(day: Date): CalendarEvent[] {
    return events.filter((e) => eventOccursOnDay(e, day));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden pb-4">
      <div className="cmd-month-head">
        {dayNames.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>

      <div className="cmd-month-grid">
        {grid.flat().map((day, i) => {
          const isCurrentMonth = day.getMonth() === currentMonth;
          const dayEvents = eventsForDay(day);
          const maxChips = 3;

          return (
            <div key={i} className={cn("cmd-month-cell", !isCurrentMonth && "is-outside")}>
              <span className={cn("num", isSameDay(day, today) && "is-today")}>
                {day.getDate()}
              </span>

              {dayEvents.slice(0, maxChips).map((event) => (
                <button
                  key={event.id}
                  type="button"
                  className="cmd-chip"
                  style={{ "--cmd-evc": getLedgerEventColor(event) } as React.CSSProperties}
                  onClick={() => onOpenEvent(event.id)}
                  title={`${event.summary}\n${formatEventTime(event.start, event.end)}`}
                >
                  {!event.isAllDay && (
                    <span className="tm">{formatMonthEventTime(event.start)}</span>
                  )}
                  <span className="tx">{event.summary || "Untitled event"}</span>
                </button>
              ))}

              {dayEvents.length > maxChips && (
                <span className="cmd-month-more">
                  +{dayEvents.length - maxChips} more
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
