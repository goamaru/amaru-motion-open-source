"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { TopBar, type WorkbenchTab } from "./top-bar";
import { LeftSidebar } from "./left-sidebar";
import { RightPanel } from "./right-panel";
import { BottomBar } from "./bottom-bar";
import { CommandView } from "./command-view";
import { EmailInbox } from "@/components/email-inbox";
import { HoldsPanel } from "./holds-panel";
import { OnboardingPanel } from "./onboarding-panel";
import { DailyBriefing } from "@/components/daily-briefing";
import { SettingsPanel } from "./settings-panel";
import { ProjectsPanel } from "./projects-panel";
import { ChatScreen } from "./chat-screen";
import { ViewTransition } from "@/components/motion/view-transition";

// The Briefing screen owns its own full-width scroll column (mono kicker,
// greeting, etc. — see DailyBriefing/.brief-*) with no extra chrome above
// it, matching EmailView below.
function BriefingView() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <DailyBriefing />
    </div>
  );
}

function EmailView() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex-1 overflow-hidden">
        <EmailInbox />
      </div>
    </div>
  );
}

function useIsNarrow() {
  return useSyncExternalStore(
    (cb) => {
      const mql = window.matchMedia("(max-width: 1180px)");
      mql.addEventListener("change", cb);
      return () => mql.removeEventListener("change", cb);
    },
    () => window.matchMedia("(max-width: 1180px)").matches,
    () => false,
  );
}

export function WorkbenchShell() {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>("briefing");
  const isNarrow = useIsNarrow();
  const [collapseOverride, setCollapseOverride] = useState<{ atNarrow: boolean; value: boolean } | null>(null);

  // "Summon, don't park": on Command the rail is closed until asked for, so the
  // day gets the whole width. Holds/Onboarding keep their existing default.
  const railDefaultCollapsed = activeTab === "command" ? true : isNarrow;
  const rightCollapsed =
    collapseOverride && collapseOverride.atNarrow === isNarrow
      ? collapseOverride.value
      : railDefaultCollapsed;
  const toggleRight = () =>
    setCollapseOverride({ atNarrow: isNarrow, value: !rightCollapsed });

  const handlePasteCapture = useCallback((event: React.ClipboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const editable = target.closest(
      'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
    );
    if (editable) return;

    event.preventDefault();
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    document.body.style.userSelect = "";
    return () => {
      document.body.style.userSelect = "";
    };
  }, [activeTab]);

  useEffect(() => {
    let cancelled = false;

    async function discoverHolds() {
      try {
        const response = await fetch("/api/holds/discover", { method: "POST" });
        const payload = await response.json().catch(() => null);
        if (cancelled) return;
        window.dispatchEvent(
          new CustomEvent("amaru:holds-discovered", {
            detail: response.ok
              ? { result: payload }
              : { error: payload?.error ?? "AI hold discovery is unavailable" },
          })
        );
      } catch (error) {
        if (cancelled) return;
        window.dispatchEvent(
          new CustomEvent("amaru:holds-discovered", {
            detail: {
              error: error instanceof Error ? error.message : "AI hold discovery is unavailable",
            },
          })
        );
      }
    }

    void discoverHolds();
    const interval = window.setInterval(() => void discoverHolds(), 10 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  function handleTabChange(tab: WorkbenchTab) {
    setActiveTab(tab);
  }

  const emailWorkspace = activeTab === "email";
  const briefingStandalone = activeTab === "briefing";
  // Holds is a standalone centred column too (see .hold-* / .wb.holds-standalone
  // in globals.css) — same no-KITT-rail, no-right-rail treatment as Briefing,
  // added as its own flag so Briefing/Command/Email's wiring is untouched.
  const holdsStandalone = activeTab === "holds";
  // Settings is the same standalone treatment (see .set-* / .wb.settings-standalone
  // in globals.css). It used to hard-navigate to the separate /settings raw
  // editor (see handleTabChange above, now removed) instead of mounting in
  // the SPA — that page still exists (linked from Fireflies/Zoom "not
  // configured" prompts and this screen's own footnote) but is no longer
  // where the top-nav SETTINGS item goes.
  const settingsStandalone = activeTab === "settings";
  // Onboarding is the same standalone treatment (see .onb-* / .wb.onboarding-
  // -standalone in globals.css) — the generator + Recent Clients column
  // needs the full center width, same as Briefing/Holds/Settings.
  const onboardingStandalone = activeTab === "onboarding";
  // Projects is the same standalone treatment (see .proj-* / .wb.projects-
  // -standalone in globals.css) — a centred column of rows, no KITT rail,
  // no right rail, same as Briefing/Holds/Settings/Onboarding.
  const projectsStandalone = activeTab === "projects";
  // Chat is the same standalone treatment (see .chat-* / .wb.chat-standalone
  // in globals.css) — KITT's full conversation gets the whole centred
  // column, no KITT rail (it IS the KITT rail's own thread, just full-width),
  // no right rail, same as Briefing/Holds/Settings/Onboarding/Projects.
  const chatStandalone = activeTab === "chat";
  const commandView = activeTab === "command";

  // On Command a closed rail leaves no stub: it is summoned from the schedule
  // header's "show tasks" button instead, so the day runs to the edge.
  const commandRailHidden = commandView && rightCollapsed;

  function renderActiveView() {
    switch (activeTab) {
      case "briefing": return <BriefingView />;
      case "command":
        return <CommandView railCollapsed={rightCollapsed} onToggleRail={toggleRight} />;
      case "email": return <EmailView />;
      case "projects": return <ProjectsPanel />;
      case "chat": return <ChatScreen />;
      case "holds": return <HoldsPanel />;
      case "onboarding": return <OnboardingPanel />;
      case "settings": return <SettingsPanel />;
      default: return null;
    }
  }

  return (
    <div
      onPasteCapture={handlePasteCapture}
      className={`wb ${
        rightCollapsed ? "right-collapsed" : ""
      } ${
        emailWorkspace ? "email-kitt-hidden" : ""
      } ${briefingStandalone ? "briefing-standalone" : ""} ${
        holdsStandalone ? "holds-standalone" : ""
      } ${
        settingsStandalone ? "settings-standalone" : ""
      } ${
        onboardingStandalone ? "onboarding-standalone" : ""
      } ${
        projectsStandalone ? "projects-standalone" : ""
      } ${
        chatStandalone ? "chat-standalone" : ""
      } ${
        commandRailHidden ? "cmd-rail-hidden" : ""
      }`}
    >
      <div className="grain" />

      <TopBar activeTab={activeTab} onTabChange={handleTabChange} />
      {!emailWorkspace && !briefingStandalone && !holdsStandalone && !settingsStandalone && !onboardingStandalone && !projectsStandalone && !chatStandalone && <LeftSidebar />}

      <main className="workbench-center relative z-[2] h-full min-h-0 min-w-0 overflow-hidden">
        <ViewTransition k={activeTab}>{renderActiveView()}</ViewTransition>
      </main>

      {!briefingStandalone && !holdsStandalone && !settingsStandalone && !onboardingStandalone && !projectsStandalone && !chatStandalone && !emailWorkspace && !commandRailHidden && (
        <RightPanel collapsed={rightCollapsed} onToggle={toggleRight} />
      )}
      <BottomBar />
    </div>
  );
}
