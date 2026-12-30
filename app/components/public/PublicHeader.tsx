"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CAGE, NAICS_PAGES, SERVICE_MENU, UEI } from "./content";
import ThemeToggle from "@/components/ThemeToggle";

/**
 * Public header: big logo, primary nav, Services mega-dropdown
 * (hover + click, keyboard accessible), mobile accordion menu.
 * Only client component in the public shell.
 */
export default function PublicHeader() {
  const pathname = usePathname();
  const [megaOpen, setMegaOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileServices, setMobileServices] = useState(false);
  const [portalsOpen, setPortalsOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const servicesBtnRef = useRef<HTMLButtonElement>(null);

  // Close menus on route change.
  useEffect(() => {
    setMegaOpen(false);
    setPortalsOpen(false);
    setMobileOpen(false);
    setMobileServices(false);
  }, [pathname]);

  // Escape closes the mega menu and returns focus to its button;
  // clicking outside the header closes it too.
  useEffect(() => {
    if (!megaOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMegaOpen(false);
        servicesBtnRef.current?.focus();
      }
    }
    function onClick(e: MouseEvent) {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMegaOpen(false);
      }
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [megaOpen]);

  const servicesActive =
    pathname === "/services" ||
    SERVICE_MENU.some((l) => l.href.split("#")[0] === pathname) ||
    pathname.startsWith("/naics-");

  function navLink(href: string, label: string) {
    return (
      <li key={href}>
        <Link
          href={href}
          className={`nav-link${pathname === href ? " active" : ""}`}
          aria-current={pathname === href ? "page" : undefined}
        >
          {label}
        </Link>
      </li>
    );
  }

  return (
    <header
      className="navbar"
      ref={headerRef}
      onMouseLeave={() => { if (!headerRef.current?.contains(document.activeElement)) setMegaOpen(false); }}
    >
      <div className="navbar-inner">
        <Link href="/" className="nav-logo" aria-label="iVIbeZ Solutions LLC — Home">
          <span className="nav-logo-crop">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="iVIbeZ Solutions LLC logo — Maryland property, facility and government services" width={220} height={64} />
          </span>
        </Link>

        <nav aria-label="Main">
          <ul className="nav-menu">
            {navLink("/", "Home")}
            <li onMouseEnter={() => setMegaOpen(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setMegaOpen(false); }}>
              <button
                ref={servicesBtnRef}
                type="button"
                className={`nav-link${servicesActive ? " active" : ""}`}
                aria-expanded={megaOpen}
                aria-controls="services-mega"
                onClick={() => setMegaOpen((v) => !v)}
                onFocus={(e) => {
                  // Keyboard focus opens the menu; mouse focus must not,
                  // or the following click would immediately toggle it shut.
                  if (e.currentTarget.matches(":focus-visible")) {
                    setMegaOpen(true);
                  }
                }}
              >
                Services <span className="chev" aria-hidden>▾</span>
              </button>
          {megaOpen && (
            <div
              className="mega"
              id="services-mega"
              onMouseEnter={() => setMegaOpen(true)}
            >
              <div className="mega-inner">
                <div>
                  <p className="mega-heading">Services</p>
                  <div className="mega-services">
                    {SERVICE_MENU.map((l) => (
                      <Link key={l.href} href={l.href} className="mega-link">
                        <strong>{l.label}</strong>
                        <span>{l.description}</span>
                      </Link>
                    ))}
                    <Link href="/services" className="mega-link">
                      <strong>All Services</strong>
                      <span>Overview of every service line</span>
                    </Link>
                  </div>
                </div>
                <div className="mega-naics">
                  <p className="mega-heading">NAICS Capabilities</p>
                  {NAICS_PAGES.map((n) => (
                    <Link key={n.code} href={`/naics-${n.code}`}>
                      <b>{n.code}</b>
                      <span>{n.description}</span>
                    </Link>
                  ))}
                </div>
                <div className="mega-feature">
                  <p className="mega-heading">Government Contracting</p>
                  <p>
                    SAM.gov-registered prime contractor serving federal, state, and
                    local agencies across the Mid-Atlantic.
                  </p>
                  <div className="reg">
                    UEI {UEI}
                    <br />
                    CAGE {CAGE}
                  </div>
                  <a href="/capability-statement.pdf" className="btn btn-primary btn-sm">
                    Capability Statement (PDF)
                  </a>
                </div>
              </div>
            </div>
          )}
            </li>
            {navLink("/#who-we-serve", "Who We Serve")}
            {navLink("/about", "About")}
            {navLink("/faq", "Resources / FAQ")}
            {navLink("/contact", "Contact")}
            <li className="portals-li" onMouseEnter={() => setPortalsOpen(true)} onMouseLeave={() => setPortalsOpen(false)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setPortalsOpen(false); }}>
              <button type="button" className="nav-link" aria-expanded={portalsOpen} aria-controls="portals-menu" onClick={() => setPortalsOpen((v) => !v)}>
                Portals <span className="chev" aria-hidden>▾</span>
              </button>
              {portalsOpen && (
                <div className="portals-menu" id="portals-menu">
                  <Link href="/login?returnTo=/client"><strong>Client Portal</strong><span>Track requests, contracts &amp; billing</span></Link>
                  <Link href="/login?returnTo=/contractor"><strong>Contractor Portal</strong><span>Assignments, documents &amp; payouts</span></Link>
                  <Link href="/contractor-apply"><strong>Apply as Contractor</strong><span>Join our contractor network</span></Link>
                </div>
              )}
            </li>
            <li className="nav-cta">
              <Link href="/request-service" className="btn btn-primary btn-sm"
                aria-current={pathname === "/request-service" ? "page" : undefined}>
                Request a Service
              </Link>
            </li>
          </ul>
        </nav>

        <div className="navbar-actions">
          <ThemeToggle />
          <button
            type="button"
            className="hamburger"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileOpen}
            aria-controls="mobile-menu"
            onClick={() => setMobileOpen((v) => !v)}
          >
            <span /><span /><span />
          </button>
        </div>
      </div>

      <div id="mobile-menu" className={`mobile-menu${mobileOpen ? " open" : ""}`}>
        <nav aria-label="Mobile">
          <Link href="/">Home</Link>
          <button
            type="button"
            className="acc"
            aria-expanded={mobileServices}
            aria-controls="mobile-services-sub"
            onClick={() => setMobileServices((v) => !v)}
          >
            Services <span aria-hidden>{mobileServices ? "−" : "+"}</span>
          </button>
          {mobileServices && (
            <div className="mobile-sub" id="mobile-services-sub">
              {SERVICE_MENU.map((l) => (
                <Link key={l.href} href={l.href}>{l.label}</Link>
              ))}
              <Link href="/services">All Services</Link>
              <div className="sub-head">NAICS Capabilities</div>
              {NAICS_PAGES.map((n) => (
                <Link key={n.code} href={`/naics-${n.code}`}>
                  {n.code} — {n.description}
                </Link>
              ))}
            </div>
          )}
          <Link href="/#who-we-serve">Who We Serve</Link>
          <Link href="/about">About</Link>
          <Link href="/faq">Resources / FAQ</Link>
          <Link href="/contact">Contact</Link>
          <Link href="/login?returnTo=/client">Client Portal</Link>
          <Link href="/login?returnTo=/contractor">Contractor Portal</Link>
          <Link href="/contractor-apply">Apply as Contractor</Link>
          <Link href="/request-service" className="btn btn-primary">
            Request a Service
          </Link>
        </nav>
      </div>
    </header>
  );
}
