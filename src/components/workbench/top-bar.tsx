"use client";

import { useSession } from "next-auth/react";
import { motion, LayoutGroup } from "motion/react";
import { Bell } from "lucide-react";
import { SPRING } from "@/lib/motion";
import { useMotionProfile } from "@/lib/use-motion-profile";

// Source order (docs/design-handoff/v5-platform/README.md): BRIEFING ·
// COMMAND · EMAIL · PROJECTS · CHAT · HOLDS · ONBOARDING · SETTINGS.
export type WorkbenchTab =
  | "briefing"
  | "command"
  | "email"
  | "projects"
  | "chat"
  | "holds"
  | "onboarding"
  | "settings";

const NAV_ITEMS: { id: WorkbenchTab; label: string }[] = [
  { id: "briefing", label: "BRIEFING" },
  { id: "command", label: "COMMAND" },
  { id: "email", label: "EMAIL" },
  { id: "projects", label: "PROJECTS" },
  { id: "chat", label: "CHAT" },
  { id: "holds", label: "HOLDS" },
  { id: "onboarding", label: "ONBOARDING" },
  { id: "settings", label: "SETTINGS" },
];

interface TopBarProps {
  activeTab: WorkbenchTab;
  onTabChange: (tab: WorkbenchTab) => void;
}

export function TopBar({ activeTab, onTabChange }: TopBarProps) {
  const { data: session } = useSession();
  const user = session?.user;
  const { reduced } = useMotionProfile();
  const initials =
    user?.name
      ?.split(" ")
      .map((n) => n[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "A";

  return (
    <header className="wb-top glass">
      <div className="brand">
        <span className="dot" />
        <span className="a">AMARU</span>
        <span className="m">MOTION</span>
      </div>

      <nav className="nav">
        <LayoutGroup>
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onTabChange(item.id)}
              className={`nav-item${isActive ? " active" : ""}`}
            >
              {item.label}
              {isActive && (
                <motion.span
                  layoutId={reduced ? undefined : "wb-active-tab"}
                  transition={SPRING.gentle}
                  className="udot"
                />
              )}
            </button>
          );
        })}
        </LayoutGroup>
      </nav>

      <div className="top-right">
        <button className="icon-btn" aria-label="Notifications">
          <Bell />
        </button>
        {user?.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={user.image}
            alt={user.name ?? "User"}
            className="avatar"
            style={{ objectFit: "cover" }}
          />
        ) : (
          <span className="avatar">{initials}</span>
        )}
      </div>
    </header>
  );
}
