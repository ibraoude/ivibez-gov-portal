"use client";

import { useSyncExternalStore } from "react";
import { useTheme } from "next-themes";

/**
 * The one system-wide light/dark toggle.
 *
 * State lives in next-themes (see app/providers.tsx): default "system"
 * (respects prefers-color-scheme), explicit choice persisted to
 * localStorage under "ivibez-theme", applied as the `dark` class on
 * <html>. Every instance of this button controls that same theme —
 * top header bar everywhere: public navbar, portal top bar, and
 * the auth pages' top bar.
 *
 * `variant="on-dark"` is for surfaces that stay navy in both themes
 * (portal sidebar); the default adapts via the --theme-* CSS variables
 * in app/globals.css. `showLabel` renders a visible "Dark mode" label
 * next to the icon.
 */
export default function ThemeToggle({
  variant = "default",
  showLabel = false,
  className = "",
}: {
  variant?: "default" | "on-dark";
  showLabel?: boolean;
  className?: string;
}) {
  const { resolvedTheme, setTheme } = useTheme();
  // resolvedTheme is unknown during SSR/first paint; render a same-size
  // placeholder until mounted so there is no hydration mismatch or
  // layout shift, and the pressed state is never wrong.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );

  const isDark = mounted && resolvedTheme === "dark";
  const label = isDark ? "Switch to light mode" : "Switch to dark mode";

  if (!mounted) {
    return (
      <span
        aria-hidden="true"
        className={`theme-toggle theme-toggle--placeholder${variant === "on-dark" ? " theme-toggle--on-dark" : ""}${showLabel ? " theme-toggle--labeled" : ""} ${className}`}
      >
        {showLabel && <span className="theme-toggle-label">Dark mode</span>}
        <span className="theme-toggle-icon" />
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      aria-label={label}
      aria-pressed={isDark}
      title={label}
      className={`theme-toggle${variant === "on-dark" ? " theme-toggle--on-dark" : ""}${showLabel ? " theme-toggle--labeled" : ""} ${className}`}
    >
      {showLabel && <span className="theme-toggle-label">Dark mode</span>}
      <span className="theme-toggle-icon" aria-hidden="true">
        {isDark ? (
          /* Sun: shown in dark mode (tap for light) */
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
          </svg>
        ) : (
          /* Moon: shown in light mode (tap for dark) */
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        )}
      </span>
    </button>
  );
}
