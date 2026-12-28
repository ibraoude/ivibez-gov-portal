"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { NAV_LINKS } from "./content";

export default function PublicHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const linkClass = (href: string) =>
    pathname === href
      ? "font-semibold text-[#A5D6A7]"
      : "font-semibold text-[#e7f0f7] transition-colors hover:text-[#A5D6A7]";

  return (
    <header className="sticky top-0 z-40 bg-[#123A8F]/95 text-white shadow-[0_2px_14px_rgba(0,0,0,0.18)] backdrop-blur">
      {/*
        Extra right padding keeps the nav clear of the app's floating
        theme toggle (fixed top-right in app/providers.tsx).
      */}
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 py-3.5 pl-5 pr-16 sm:pr-32 2xl:pr-5">
        <Link href="/" className="flex items-center gap-3" aria-label="iVIbeZ Solutions LLC — Home">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-gradient-to-br from-[#2E7D32] to-[#43A047] text-lg font-black text-white">
            iV
          </span>
          <span className="text-lg font-extrabold leading-tight tracking-wide">
            iVIbeZ Solutions
            <small className="block text-[0.7rem] font-medium uppercase tracking-[0.14em] text-[#bcd3e6]">
              LLC · Glen Burnie, Maryland
            </small>
          </span>
        </Link>

        <nav aria-label="Main" className="hidden items-center gap-6 md:flex">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={pathname === link.href ? "page" : undefined}
              className={`text-[0.95rem] ${linkClass(link.href)}`}
            >
              {link.label}
            </Link>
          ))}
          <Link
            href="/login"
            className="rounded-[10px] bg-[#2E7D32] px-5 py-2.5 font-bold text-white transition-colors hover:bg-[#43A047]"
          >
            Portal Login
          </Link>
        </nav>

        <button
          type="button"
          className="p-1 text-white md:hidden"
          aria-label="Menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <X className="h-7 w-7" /> : <Menu className="h-7 w-7" />}
        </button>
      </div>

      {open && (
        <nav
          aria-label="Main"
          className="flex flex-col items-start gap-4 bg-[#123A8F] px-6 py-5 md:hidden"
        >
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={pathname === link.href ? "page" : undefined}
              className={linkClass(link.href)}
              onClick={() => setOpen(false)}
            >
              {link.label}
            </Link>
          ))}
          <Link
            href="/login"
            className="rounded-[10px] bg-[#2E7D32] px-5 py-2.5 font-bold text-white transition-colors hover:bg-[#43A047]"
            onClick={() => setOpen(false)}
          >
            Portal Login
          </Link>
        </nav>
      )}
    </header>
  );
}
