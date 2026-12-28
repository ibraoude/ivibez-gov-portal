"use client";

import type { ReactNode } from "react";
import { ThemeProvider } from "next-themes";
import { MotionConfig, AnimatePresence, motion } from "framer-motion";

/**
 * Global client providers.
 *
 * WCAG 2.2 AA (IV-02/IV-03): the theme is forced to light until a dark
 * theme is actually designed. The previous system-default dark mode
 * rendered auth/public surfaces near-white on white, and the floating
 * theme toggle overlaid the header CTA/hamburger as the first tab stop.
 * Both are removed; the public shell is hard-coded white/navy anyway.
 *
 * IV-04: route-transition wrapper is a plain div — each shell renders
 * its own single <main id="main-content"> landmark.
 */
export default function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider attribute="class" forcedTheme="light" enableSystem={false}>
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
