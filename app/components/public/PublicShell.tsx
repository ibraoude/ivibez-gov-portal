import type { ReactNode } from "react";
import PublicHeader from "./PublicHeader";
import PublicFooter from "./PublicFooter";

/** Shared chrome (header + footer) for the public website pages. */
export default function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-[#f5f8fa] text-[#17212b] dark:bg-neutral-950 dark:text-gray-100">
      <PublicHeader />
      <main className="flex-1">{children}</main>
      <PublicFooter />
    </div>
  );
}

export const btnPrimary =
  "inline-block rounded-[10px] bg-[#0e7c86] px-5 py-3 font-bold text-white transition-colors hover:bg-[#14a3ad]";

export const btnGhost =
  "inline-block rounded-[10px] border-2 border-white/70 px-5 py-[10px] font-bold text-white transition-colors hover:border-white hover:bg-white/10";

export const btnDark =
  "inline-block rounded-[10px] bg-[#0a2342] px-5 py-3 font-bold text-white transition-colors hover:bg-[#102f57] dark:bg-[#0e7c86] dark:hover:bg-[#14a3ad]";

export const eyebrow =
  "text-[0.78rem] font-extrabold uppercase tracking-[0.16em] text-[#7fe3ea]";

export const heroSection =
  "bg-gradient-to-br from-[#0a2342] via-[#102f57] to-[#0d4a5c] text-white";

export const wrap = "mx-auto max-w-6xl px-5";

export const sectionHeading =
  "text-3xl font-bold leading-tight text-[#0a2342] dark:text-white";

export const sectionSub = "mt-2 max-w-3xl text-[#5b6b7a] dark:text-gray-400";
