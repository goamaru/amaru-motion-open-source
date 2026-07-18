"use client";

import { type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE, SLIDE_TABS } from "@/lib/motion";

/**
 * Crossfades center-pane tab content. The incoming tab mounts in parallel
 * (mode="popLayout") so heavy tabs (email/command) keep today's time-to-content —
 * no exit-then-refetch serialization. Lightweight tabs additionally rise.
 */
export function ViewTransition({ k, children }: { k: string; children: ReactNode }) {
  const { reduced } = useMotionProfile();
  const slide = !reduced && SLIDE_TABS.has(k);

  return (
    <AnimatePresence initial={false} mode="popLayout">
      <motion.div
        key={k}
        className="h-full w-full"
        initial={{ opacity: 0, y: slide ? 8 : 0 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: slide ? -8 : 0 }}
        transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
