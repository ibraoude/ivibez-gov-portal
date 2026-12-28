import type { ReactNode } from "react";
import PublicHeader from "./PublicHeader";
import PublicFooter from "./PublicFooter";
import "./public-site.css";

/** Shared public-site shell: header, main, footer (public-site.css). */
export default function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="ivibez-public flex min-h-screen flex-col">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <PublicHeader />
      <main id="main-content" tabIndex={-1} className="flex-1">{children}</main>
      <PublicFooter />
    </div>
  );
}

// Shared class-name helpers for public pages.
export const btnPrimary = "btn btn-primary";
export const btnGhost = "btn btn-outline-white";
export const btnDark = "btn btn-secondary";
export const eyebrow = "section-label on-dark";
export const heroSection = "page-hero";
export const wrap = "container";
export const sectionHeading = "section-title";
export const sectionSub = "section-subtitle";
