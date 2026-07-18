import { google, calendar_v3 } from "googleapis";
import { randomUUID } from "node:crypto";
import { query } from "./db";

interface AccountTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

export type CalendarInviteResponseStatus =
  | "accepted"
  | "tentative"
  | "declined";

/**
 * Get the stored Google tokens for the single user.
 * Since this is a single-user app, we grab the first Google account.
 */
async function getTokens(): Promise<AccountTokens | null> {
  const rows = await query<AccountTokens>(
    `SELECT access_token, refresh_token, expires_at
     FROM accounts
     WHERE provider = 'google'
     LIMIT 1`
  );
  return rows[0] ?? null;
}

/**
 * Update stored tokens after a refresh.
 */
async function updateTokens(
  accessToken: string,
  expiresAt: number
): Promise<void> {
  await query(
    `UPDATE accounts
     SET access_token = $1, expires_at = $2
     WHERE provider = 'google'`,
    [accessToken, expiresAt]
  );
}

/**
 * Get an authenticated Google Calendar client.
 * Handles token refresh automatically.
 */
export async function getCalendarClient(): Promise<calendar_v3.Calendar> {
  const tokens = await getTokens();
  if (!tokens) {
    throw new Error("No Google account linked. Please sign in first.");
  }

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );

  oauth2Client.setCredentials({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: tokens.expires_at * 1000,
  });

  // Proactively refresh if token expired or expiring within 5 minutes
  const now = Date.now();
  const expiresIn = tokens.expires_at * 1000 - now;
  if (expiresIn < 5 * 60 * 1000) {
    try {
      const { credentials } = await oauth2Client.refreshAccessToken();
      if (credentials.access_token && credentials.expiry_date) {
        await updateTokens(
          credentials.access_token,
          Math.floor(credentials.expiry_date / 1000)
        );
        oauth2Client.setCredentials(credentials);
      }
    } catch (err) {
      console.error(
        "[google-calendar] Token refresh failed — user may need to re-authenticate:",
        err instanceof Error ? err.message : err
      );
    }
  }

  // Auto-refresh: listen for new tokens (catch errors to prevent server crash)
  oauth2Client.on("tokens", (newTokens) => {
    if (newTokens.access_token && newTokens.expiry_date) {
      updateTokens(
        newTokens.access_token,
        Math.floor(newTokens.expiry_date / 1000)
      ).catch((err) =>
        console.error("[google-calendar] Failed to persist refreshed token:", err)
      );
    }
  });

  return google.calendar({ version: "v3", auth: oauth2Client });
}

/**
 * List events for a given time range.
 */
export async function listEvents(
  timeMin: Date,
  timeMax: Date,
  calendarId = "primary"
): Promise<calendar_v3.Schema$Event[]> {
  const calendar = await getCalendarClient();
  const response = await calendar.events.list({
    calendarId,
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 100,
  });
  return response.data.items ?? [];
}

/**
 * Create a calendar event.
 */
export async function createEvent(
  event: calendar_v3.Schema$Event,
  calendarId = "primary"
): Promise<calendar_v3.Schema$Event> {
  const calendar = await getCalendarClient();
  const response = await calendar.events.insert({
    calendarId,
    requestBody: event,
    conferenceDataVersion: event.conferenceData ? 1 : undefined,
  });
  return response.data;
}

/**
 * Get a single calendar event.
 */
export async function getEvent(
  eventId: string,
  calendarId = "primary"
): Promise<calendar_v3.Schema$Event> {
  const calendar = await getCalendarClient();
  const response = await calendar.events.get({ calendarId, eventId });
  return response.data;
}

/**
 * Delete a calendar event.
 */
export async function deleteEvent(
  eventId: string,
  calendarId = "primary"
): Promise<void> {
  const calendar = await getCalendarClient();
  await calendar.events.delete({ calendarId, eventId });
}

/**
 * Update an existing calendar event's timing.
 */
export async function updateEvent(
  eventId: string,
  event: {
    start: string;
    end: string;
    isAllDay?: boolean;
    timeZone?: string;
    summary?: string;
    description?: string | null;
    location?: string | null;
    attendees?: string[];
    addGoogleMeet?: boolean;
    clearConferenceData?: boolean;
    recurrence?: string[];
    extendedPrivate?: Record<string, string>;
  },
  calendarId = "primary"
): Promise<calendar_v3.Schema$Event> {
  const calendar = await getCalendarClient();
  const requestBody: calendar_v3.Schema$Event = event.isAllDay
    ? {
        start: { date: event.start.slice(0, 10) },
        end: { date: event.end.slice(0, 10) },
      }
    : {
        start: { dateTime: event.start, timeZone: event.timeZone || undefined },
        end: { dateTime: event.end, timeZone: event.timeZone || undefined },
      };

  if (event.summary !== undefined) requestBody.summary = event.summary;
  if (event.description !== undefined) requestBody.description = event.description || undefined;
  if (event.location !== undefined) requestBody.location = event.location || undefined;
  if (event.attendees !== undefined) {
    requestBody.attendees = event.attendees
      .filter((email) => email.trim().length > 0)
      .map((email) => ({ email: email.trim() }));
  }
  if (event.recurrence !== undefined) {
    requestBody.recurrence = event.recurrence.length > 0 ? event.recurrence : undefined;
  }
  if (event.extendedPrivate !== undefined) {
    requestBody.extendedProperties = {
      private: event.extendedPrivate,
    };
  }
  if (event.addGoogleMeet) {
    requestBody.conferenceData = {
      createRequest: {
        requestId: randomUUID(),
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
  }
  if (event.clearConferenceData) {
    requestBody.conferenceData = null as unknown as calendar_v3.Schema$ConferenceData;
  }

  const response = await calendar.events.patch({
    calendarId,
    eventId,
    requestBody,
    conferenceDataVersion:
      event.addGoogleMeet || event.clearConferenceData ? 1 : undefined,
  });

  return response.data;
}

export async function respondToEventInvitation(
  eventId: string,
  responseStatus: CalendarInviteResponseStatus,
  calendarId = "primary"
): Promise<calendar_v3.Schema$Event> {
  const calendar = await getCalendarClient();
  const existing = await getEvent(eventId, calendarId);
  const attendees = existing.attendees ?? [];

  if (attendees.length === 0) {
    throw new Error("This event does not have attendee data to update.");
  }

  const attendeeIndex = attendees.findIndex((attendee) => attendee.self);
  if (attendeeIndex === -1) {
    throw new Error("Could not find the current attendee on this event.");
  }

  const nextAttendees = attendees.map((attendee, index) =>
    index === attendeeIndex
      ? { ...attendee, responseStatus }
      : attendee
  );

  const response = await calendar.events.patch({
    calendarId,
    eventId,
    sendUpdates: "all",
    requestBody: {
      attendees: nextAttendees,
    },
  });

  return response.data;
}
