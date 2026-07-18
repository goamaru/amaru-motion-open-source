"use client";

import { useState, useEffect } from "react";

interface NextEvent {
  summary: string;
  start: string;
}

export function BottomBar() {
  const [nextEvent, setNextEvent] = useState<NextEvent | null>(null);
  const [minutesUntil, setMinutesUntil] = useState<number | null>(null);

  useEffect(() => {
    async function fetchNext() {
      try {
        const res = await fetch("/api/calendar/today");
        if (!res.ok) return;
        const events = await res.json();
        const now = new Date();
        const upcoming = events
          .filter((e: { start: string }) => new Date(e.start) > now)
          .sort((a: { start: string }, b: { start: string }) =>
            new Date(a.start).getTime() - new Date(b.start).getTime()
          );
        if (upcoming.length > 0) {
          setNextEvent({ summary: upcoming[0].summary, start: upcoming[0].start });
        }
      } catch {
        // Bottom bar is non-critical
      }
    }
    fetchNext();
    const interval = setInterval(fetchNext, 60_000);
    return () => clearInterval(interval);
  }, []);

  // Update countdown every minute
  useEffect(() => {
    if (!nextEvent) return;
    function update() {
      const diff = Math.round((new Date(nextEvent!.start).getTime() - Date.now()) / 60_000);
      setMinutesUntil(diff > 0 ? diff : null);
    }
    update();
    const interval = setInterval(update, 30_000);
    return () => clearInterval(interval);
  }, [nextEvent]);

  const timeLabel = minutesUntil != null
    ? minutesUntil >= 60
      ? `${Math.floor(minutesUntil / 60)}h ${minutesUntil % 60}m`
      : `${minutesUntil} minutes`
    : null;

  return (
    <footer className="wb-bottom glass">
      {/* Next meeting */}
      <div className="next">
        {nextEvent && timeLabel ? (
          <>
            <span className="nd" />
            <span className="lbl">NEXT</span>
            <span className="ev">{nextEvent.summary}</span>
            <span className="in">in {timeLabel}</span>
          </>
        ) : (
          <span className="in">No upcoming meetings</span>
        )}
      </div>

      {/* System status */}
      <span className="status">
        <span className="live">●</span> SYST_ON · AMARU_v4.2
      </span>
    </footer>
  );
}
