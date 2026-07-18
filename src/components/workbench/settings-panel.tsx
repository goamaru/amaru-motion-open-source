"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  MapPin,
  Video,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Stagger, StaggerItem } from "@/components/motion/stagger";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";
import { getInitials } from "@/lib/email-inbox-helpers";
import { redirectToGoogleReconnect } from "@/lib/google-reauth-client";
import { DEFAULT_SIGNATURE, loadSignature, saveSignature } from "@/lib/email-signature";
import {
  ASSISTANT_MEMORY_KEY,
  ASSISTANT_VOICE_KEY,
  BOOKING_LINK_KEY,
  EMAIL_FROM_NAME_KEY,
  FIREFLIES_KEYS,
  GOOGLE_MAPS_KEYS,
  ZOOM_KEYS,
  findSettingValue,
  googleCalendarStatusFromResponse,
  isIntegrationConnected,
  parseBooleanSetting,
  withUpdatedSettingValue,
  type GoogleCalendarStatus,
  type SettingsByCategory,
} from "@/lib/settings-helpers";

/* ─── Fetch-error helpers (mirrors holds-panel.tsx's local convention —
   every panel owns its own tiny "read the API's { error } body" helper
   rather than sharing one, so no panel depends on another's internals) ── */

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof (payload as { error?: unknown }).error === "string"
  ) {
    return (payload as { error: string }).error;
  }
  return fallback;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return extractErrorMessage(body, fallback);
}

// Static practice descriptor shown under the user's name — mirrors
// USER_FIRST_NAME in daily-briefing.tsx: no settings key backs this (see
// src/lib/settings.ts), it's the same real-world identity the design
// hardcodes (docs/design-handoff/v5-platform/README.md, screen 8: Settings).
const PROFILE_TAGLINE = "Coaching & advisory";

type Phase = "skeleton" | "error" | "content";

/* ─── Component ──────────────────────────────────────────────────────── */

export function SettingsPanel() {
  const { data: session } = useSession();
  const { reduced } = useMotionProfile();

  const [settings, setSettings] = useState<SettingsByCategory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set());
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const [editingProfile, setEditingProfile] = useState(false);
  const [profileDraft, setProfileDraft] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [signature, setSignature] = useState(DEFAULT_SIGNATURE);
  const [editingSignature, setEditingSignature] = useState(false);
  const [signatureDraft, setSignatureDraft] = useState("");

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [calendarStatus, setCalendarStatus] = useState<GoogleCalendarStatus | "checking">(
    "checking"
  );
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  // HubSpot's credential can come from the settings table OR from
  // process.env.HUBSPOT_ACCESS_TOKEN (see getAccessToken in src/lib/hubspot.ts),
  // and the env fallback is invisible to GET /api/settings. Deriving "connected"
  // from the settings payload therefore reports a working HubSpot as
  // disconnected. Ask the server the same question Email asks instead.
  const [hubspotStatus, setHubspotStatus] = useState<"checking" | "connected" | "disconnected" | "error">(
    "checking"
  );
  const [hubspotError, setHubspotError] = useState<string | null>(null);

  /* ─── Load: settings, signature (localStorage), Google Calendar status ── */

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/settings");
      if (!res.ok) {
        setError(await readErrorMessage(res, "Failed to load settings"));
        return;
      }
      setSettings(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  useEffect(() => {
    setSignature(loadSignature());
  }, []);

  // Google Calendar has no settings-table credential — its "Connected"
  // status is the same live auth/session state Email already surfaces via
  // requiresGoogleReconnect (email-inbox.tsx), checked here the same way:
  // make the real call, read the real reauth signal.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/calendar/today");
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        const status = googleCalendarStatusFromResponse(res.ok, body);
        setCalendarStatus(status);
        setCalendarError(
          status === "error" ? extractErrorMessage(body, "Could not check Google Calendar") : null
        );
      } catch (err) {
        if (cancelled) return;
        setCalendarStatus("error");
        setCalendarError(err instanceof Error ? err.message : "Could not check Google Calendar");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Authoritative HubSpot status: GET /api/integrations/hubspot -> { configured },
  // which calls isHubSpotConfigured() server-side and so honours the env fallback.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/integrations/hubspot");
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          setHubspotStatus("error");
          setHubspotError(extractErrorMessage(body, "Could not check HubSpot"));
          return;
        }
        setHubspotStatus(body?.configured ? "connected" : "disconnected");
        setHubspotError(null);
      } catch (err) {
        if (cancelled) return;
        setHubspotStatus("error");
        setHubspotError(err instanceof Error ? err.message : "Could not check HubSpot");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ─── Derived display values ─────────────────────────────────────── */

  const sessionName = session?.user?.name ?? null;
  const sessionEmail = session?.user?.email ?? "";
  const fromNameSetting = findSettingValue(settings, EMAIL_FROM_NAME_KEY);
  const displayName = (fromNameSetting && fromNameSetting.trim()) || sessionName || "Your Name";
  const initials = getInitials(displayName || sessionEmail);

  const bookingLink = findSettingValue(settings, BOOKING_LINK_KEY) ?? "";
  const memoryEnabled = parseBooleanSetting(findSettingValue(settings, ASSISTANT_MEMORY_KEY), true);
  const voiceEnabled = parseBooleanSetting(findSettingValue(settings, ASSISTANT_VOICE_KEY), true);

  const hubspotConnected = hubspotStatus === "connected";
  const firefliesConnected = isIntegrationConnected(settings, FIREFLIES_KEYS);
  const zoomConnected = isIntegrationConnected(settings, ZOOM_KEYS);
  const mapsConnected = isIntegrationConnected(settings, GOOGLE_MAPS_KEYS);

  const phase: Phase = loading ? "skeleton" : error ? "error" : "content";

  /* ─── Actions ─────────────────────────────────────────────────────── */

  // Optimistic flip + revert-with-visible-error on failure (never a *silent*
  // revert — the row always shows why, per the task's hard rule).
  async function handleToggle(key: string, currentValue: boolean) {
    if (savingKeys.has(key)) return;
    const nextValue = currentValue ? "false" : "true";
    const prevValue = currentValue ? "true" : "false";

    setSettings((prev) => withUpdatedSettingValue(prev, key, nextValue));
    setSavingKeys((prev) => new Set(prev).add(key));
    setRowErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: [{ key, value: nextValue }] }),
      });
      if (!res.ok) {
        const message = await readErrorMessage(res, "Could not save this preference");
        setSettings((prev) => withUpdatedSettingValue(prev, key, prevValue));
        setRowErrors((prev) => ({ ...prev, [key]: message }));
        return;
      }
      // Apply the now-confirmed value locally rather than replacing the
      // whole payload with the response: a second toggle flipped while this
      // request was in flight would already have applied its own optimistic
      // update, and overwriting wholesale here could momentarily clobber it
      // with the pre-request server state for that other key.
      setSettings((prev) => withUpdatedSettingValue(prev, key, nextValue));
    } catch (err) {
      setSettings((prev) => withUpdatedSettingValue(prev, key, prevValue));
      setRowErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : "Could not save this preference",
      }));
    } finally {
      setSavingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  function openProfileEdit() {
    setProfileDraft(displayName);
    setProfileError(null);
    setEditingProfile(true);
  }

  async function handleSaveProfile() {
    const value = profileDraft.trim();
    if (!value) {
      setProfileError("Name can't be empty");
      return;
    }
    setSavingProfile(true);
    setProfileError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: [{ key: EMAIL_FROM_NAME_KEY, value }] }),
      });
      if (!res.ok) {
        setProfileError(await readErrorMessage(res, "Could not save your name"));
        return;
      }
      // Same reasoning as handleToggle: apply the confirmed value locally
      // instead of a wholesale replace, so this can't race a concurrent
      // preference toggle's own in-flight optimistic update.
      setSettings((prev) => withUpdatedSettingValue(prev, EMAIL_FROM_NAME_KEY, value));
      setEditingProfile(false);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not save your name");
    } finally {
      setSavingProfile(false);
    }
  }

  function openSignatureEdit() {
    setSignatureDraft(signature);
    setEditingSignature(true);
  }

  function handleSaveSignature() {
    saveSignature(signatureDraft);
    setSignature(signatureDraft);
    setEditingSignature(false);
  }

  async function handleCopyBookingLink() {
    if (!bookingLink) return;
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard access isn't available here — copy the link manually.");
      }
      await navigator.clipboard.writeText(bookingLink);
      setCopyError(null);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : "Could not copy the link");
    }
  }

  async function handleReconnectGoogle() {
    setReconnecting(true);
    try {
      await redirectToGoogleReconnect();
    } finally {
      // Only returns early (without navigating away) when window is
      // undefined — reset either way so the button can't get stuck.
      setReconnecting(false);
    }
  }

  /* ─── Render ──────────────────────────────────────────────────────── */

  return (
    <div className="set-scroll scroll">
      <AnimatePresence mode="wait">
        <motion.div
          key={phase}
          className="set-col"
          initial={{ opacity: 0, y: reduced ? 0 : 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
        >
          {phase === "skeleton" && (
            <div aria-busy="true" aria-label="Loading settings">
              <Skeleton className="set-skel-kicker" />
              <Skeleton className="set-skel-title" />
              <Skeleton className="set-skel-row" />
              <Skeleton className="set-skel-row" />
              <Skeleton className="set-skel-row" />
            </div>
          )}

          {phase === "error" && (
            <div className="set-error" role="alert">
              <AlertCircle />
              <span>{error}</span>
            </div>
          )}

          {phase === "content" && (
            <Stagger>
              <StaggerItem>
                <div className="set-kicker">SETTINGS</div>
                <h1 className="set-title">Your workspace</h1>
              </StaggerItem>

              {/* ── PROFILE ── */}
              <StaggerItem>
                <div className="set-section-kicker set-section-kicker--first">PROFILE</div>

                <div className="set-row set-row--first set-profile-row">
                  <span className="set-avatar">{initials}</span>
                  <div className="set-row-text">
                    <div className="set-profile-name">{displayName}</div>
                    <div className="set-profile-meta">
                      {sessionEmail || "No email on this session"} · {PROFILE_TAGLINE}
                    </div>
                  </div>
                  {!editingProfile && (
                    <button type="button" className="set-edit-btn" onClick={openProfileEdit}>
                      Edit
                    </button>
                  )}
                </div>
                {editingProfile && (
                  <div className="set-editor">
                    <input
                      type="text"
                      className="set-input"
                      value={profileDraft}
                      onChange={(e) => setProfileDraft(e.target.value)}
                      placeholder="Display name used on outgoing email"
                      autoFocus
                    />
                    {profileError && <div className="set-row-error">{profileError}</div>}
                    <div className="set-editor-actions">
                      <button
                        type="button"
                        className="set-save-btn"
                        onClick={handleSaveProfile}
                        disabled={savingProfile}
                      >
                        {savingProfile ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        className="set-cancel-btn"
                        onClick={() => setEditingProfile(false)}
                        disabled={savingProfile}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="set-row set-signature-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Signature</div>
                    <div className="set-row-desc">Appended to every reply you send.</div>
                    {!editingSignature && (
                      <div className="set-signature-preview">{signature || DEFAULT_SIGNATURE}</div>
                    )}
                    {editingSignature && (
                      <div className="set-editor">
                        <textarea
                          className="set-textarea"
                          value={signatureDraft}
                          onChange={(e) => setSignatureDraft(e.target.value)}
                          rows={4}
                          autoFocus
                        />
                        <div className="set-editor-actions">
                          <button type="button" className="set-save-btn" onClick={handleSaveSignature}>
                            Save
                          </button>
                          <button
                            type="button"
                            className="set-cancel-btn"
                            onClick={() => setEditingSignature(false)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {!editingSignature && (
                    <button type="button" className="set-edit-btn" onClick={openSignatureEdit}>
                      Edit
                    </button>
                  )}
                </div>

                <div className="set-row set-booking-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Booking link</div>
                    <div className="set-row-desc">Share to let clients grab an open slot.</div>
                    {copyError && <div className="set-row-error">{copyError}</div>}
                  </div>
                  <div className="set-booking-value-group">
                    <span className={cn("set-booking-value", !bookingLink && "is-empty")}>
                      {bookingLink || "Not set"}
                    </span>
                    <button
                      type="button"
                      title="Copy"
                      className={cn("set-copy-btn", copied && "is-copied")}
                      onClick={handleCopyBookingLink}
                      disabled={!bookingLink}
                    >
                      {copied ? <Check /> : <Copy />}
                    </button>
                  </div>
                </div>
              </StaggerItem>

              {/* ── PREFERENCES ── */}
              <StaggerItem>
                <div className="set-section-kicker">PREFERENCES</div>

                <div className="set-row set-row--first set-pref-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Assistant memory</div>
                    <div className="set-row-desc">KITT keeps conversation history across sessions.</div>
                    {rowErrors[ASSISTANT_MEMORY_KEY] && (
                      <div className="set-row-error">{rowErrors[ASSISTANT_MEMORY_KEY]}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={memoryEnabled}
                    aria-label="Assistant memory"
                    className={cn("set-toggle", memoryEnabled && "is-on")}
                    onClick={() => handleToggle(ASSISTANT_MEMORY_KEY, memoryEnabled)}
                    disabled={savingKeys.has(ASSISTANT_MEMORY_KEY)}
                  >
                    <span className="set-toggle-thumb" />
                  </button>
                </div>

                <div className="set-row set-pref-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Voice control</div>
                    <div className="set-row-desc">Allow the assistant sidecar to speak through KITT.</div>
                    {rowErrors[ASSISTANT_VOICE_KEY] && (
                      <div className="set-row-error">{rowErrors[ASSISTANT_VOICE_KEY]}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={voiceEnabled}
                    aria-label="Voice control"
                    className={cn("set-toggle", voiceEnabled && "is-on")}
                    onClick={() => handleToggle(ASSISTANT_VOICE_KEY, voiceEnabled)}
                    disabled={savingKeys.has(ASSISTANT_VOICE_KEY)}
                  >
                    <span className="set-toggle-thumb" />
                  </button>
                </div>
              </StaggerItem>

              {/* ── INTEGRATIONS ── */}
              <StaggerItem>
                <div className="set-section-kicker">INTEGRATIONS</div>

                <div className="set-row set-row--first set-integration-row">
                  <span className="set-integration-icon is-orange">
                    <Building2 />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">HubSpot</div>
                    <div className="set-integration-desc">
                      Contacts, deals and log-to-CRM in the reading view.
                    </div>
                    {hubspotStatus === "error" && hubspotError && (
                      <div className="set-row-error">{hubspotError}</div>
                    )}
                  </div>
                  <IntegrationStatus connected={hubspotConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon is-blue">
                    <Clock />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Fireflies</div>
                    <div className="set-integration-desc">Meeting notes become tasks automatically.</div>
                  </div>
                  <IntegrationStatus connected={firefliesConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon">
                    <Video />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Zoom</div>
                    <div className="set-integration-desc">
                      Auto-create and sync a meeting link on calendar events.
                    </div>
                  </div>
                  <IntegrationStatus connected={zoomConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon">
                    <MapPin />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Google Maps</div>
                    <div className="set-integration-desc">Autocomplete event locations as you type.</div>
                  </div>
                  <IntegrationStatus connected={mapsConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon">
                    <Calendar />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Google Calendar</div>
                    <div className="set-integration-desc">Two-way sync with your schedule.</div>
                    {calendarStatus === "error" && calendarError && (
                      <div className="set-row-error">{calendarError}</div>
                    )}
                  </div>
                  {calendarStatus === "connected" && <IntegrationStatus connected />}
                  {calendarStatus === "checking" && <span className="set-status is-muted">Checking…</span>}
                  {calendarStatus === "error" && <span className="set-status is-muted">Status unknown</span>}
                  {calendarStatus === "needs-reconnect" && (
                    <button
                      type="button"
                      className="set-reconnect-btn"
                      onClick={handleReconnectGoogle}
                      disabled={reconnecting}
                    >
                      {reconnecting ? "Reconnecting…" : "Reconnect"}
                    </button>
                  )}
                </div>

                <p className="set-footnote">
                  API keys and other advanced configuration live in{" "}
                  <a href="/settings">advanced settings</a>.
                </p>
              </StaggerItem>
            </Stagger>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function IntegrationStatus({ connected }: { connected: boolean }) {
  if (!connected) {
    return <span className="set-status is-muted">Not connected</span>;
  }
  return (
    <span className="set-status">
      <span className="set-status-dot" />
      Connected
    </span>
  );
}
