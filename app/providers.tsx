"use client";

import type { ReactNode } from "react";
import { ThemeProvider } from "next-themes";
import { MotionConfig, AnimatePresence, motion } from "framer-motion";

/**
 * Global client providers.
 *
 * One system-wide theme (components/ThemeToggle.tsx is the only toggle):
 * class strategy (`html.dark`), defaults to the OS preference
 * (prefers-color-scheme via enableSystem + defaultTheme="system"), and
 * an explicit light/dark choice is persisted to localStorage under
 * "ivibez-theme" by next-themes. Dark surfaces are designed in
 * app/globals.css + app/components/public/public-site.css (WCAG AA in
 * both themes); the toggle sits in the public header, the portal
 * sidebar footer, and the auth-card corner — never floating over the
 * header.
 *
 * IV-04: route-transition wrapper is a plain div — each shell renders
 * its own single <main id="main-content"> landmark.
 */
export default function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      storageKey="ivibez-theme"
    >
      <MotionConfig reducedMotion="user">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            {children}
          </motion.div>
        </AnimatePresence>
      </MotionConfig>
    </ThemeProvider>
  );
}
