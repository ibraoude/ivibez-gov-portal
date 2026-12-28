import Link from "next/link";
import {
  ARMY_RESERVE_DISCLAIMER,
  ARMY_RESERVE_FOOTER_LINE,
  CAGE,
  EMAIL,
  FOOTPRINT_LONG,
  LOCATION,
  NAICS_PAGES,
  PHONE_DISPLAY,
  PHONE_HREF,
  SERVICE_MENU,
  UEI,
} from "./content";

const COMPANY_LINKS = [
  { href: "/about", label: "About" },
  { href: "/#who-we-serve", label: "Who We Serve" },
  { href: "/realtors", label: "Realtors" },
  { href: "/investors", label: "Investors" },
  { href: "/appointments", label: "Appointments" },
  { href: "/referral-form", label: "Refer a Seller ($500)" },
  { href: "/reviews", label: "Reviews & Referrals" },
  { href: "/login?returnTo=/client", label: "Client Portal" },
  { href: "/login?returnTo=/contractor", label: "Contractor Portal" },
  { href: "/contractor-apply", label: "Apply as Contractor" },
] as const;

const GOVERNMENT_LINKS = [
  { href: "/government-contracting", label: "Government Contracting" },
  { href: "/gov-home", label: "Government Services" },
  { href: "/facility-services", label: "Facility Services by NAICS" },
  { href: "/contact-us-gov", label: "Contracting Inquiries" },
] as const;

const LEGAL_LINKS = [
  { href: "/privacy", label: "Privacy" },
  { href: "/terms-of-use", label: "Terms of Use" },
  { href: "/pi-information-request-self", label: "Privacy Information Request" },
  { href: "/faq", label: "Resources / FAQ" },
] as const;

function LinkColumn({
  title,
  links,
}: {
  title: string;
  links: readonly { href: string; label: string }[];
}) {
  return (
    <div>
      <h2>{title}</h2>
      <ul>
        {links.map((l) => (
          <li key={l.href}>
            <Link href={l.href}>{l.label}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function PublicFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="footer-main">
        <div>
          <Link href="/" className="footer-logo" aria-label="iVIbeZ Solutions LLC — Home">
            <span className="nav-logo-crop">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="iVIbeZ Solutions LLC logo" width={220} height={64} loading="lazy" />
            </span>
          </Link>
          <p>
            Property, facility, professional, technology, and government
            solutions for homeowners, businesses, commercial organizations,
            and government agencies.
          </p>
          <p className="footer-army">{ARMY_RESERVE_FOOTER_LINE}</p>
          <p className="footer-reg">
            <b>SAM.gov Registered</b>
            <br />
            UEI {UEI} · CAGE {CAGE}
            <br />
            <a href="/capability-statement.pdf" className="text-link on-dark">
              Capability Statement (PDF)
            </a>
          </p>
        </div>

        <LinkColumn title="Services" links={SERVICE_MENU} />
        <LinkColumn title="Company" links={COMPANY_LINKS} />

        <div>
          <h2>Government</h2>
          <ul>
            {GOVERNMENT_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href}>{l.label}</Link>
              </li>
            ))}
            {NAICS_PAGES.slice(0, 4).map((n) => (
              <li key={n.code}>
                <Link href={`/naics-${n.code}`}>
                  NAICS {n.code} — {n.description}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h2>Contact</h2>
          <ul>
            <li>
              <a href={PHONE_HREF}>{PHONE_DISPLAY}</a>
            </li>
            <li>
              <a href={`mailto:${EMAIL}`}>{EMAIL}</a>
            </li>
            <li>{LOCATION}</li>
            <li>
              <Link href="/request-service">Request a Service</Link>
            </li>
            <li>
              <Link href="/seller">Sell Your House Fast in Maryland</Link>
            </li>
          </ul>
          <h2 style={{ marginTop: 32 }}>Legal</h2>
          <ul>
            {LEGAL_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href}>{l.label}</Link>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="footer-bottom">
        <div className="footer-bottom-inner">
          <span>© {year} iVIbeZ Solutions LLC. All rights reserved.</span>
          <span>Serving {FOOTPRINT_LONG}</span>
          <span>{ARMY_RESERVE_DISCLAIMER}</span>
        </div>
      </div>
    </footer>
  );
}
