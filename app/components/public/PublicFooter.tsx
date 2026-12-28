import Link from "next/link";
import {
  CAGE,
  EMAIL,
  FOOTPRINT_LONG,
  LOCATION,
  FOOTER_LINKS,
  NAV_LINKS,
  PHONE_DISPLAY,
  PHONE_HREF,
  UEI,
} from "./content";

export default function PublicFooter() {
  const year = new Date().getFullYear();

  return (
    <footer className="mt-5 bg-[#123A8F] pb-7 pt-11 text-[#c9dcee]">
      <div className="mx-auto max-w-6xl px-5">
        <div className="grid gap-8 md:grid-cols-[2fr_1fr_1fr]">
          <div>
            <h4 className="mb-3 font-bold text-white">iVIbeZ Solutions LLC</h4>
            <p className="leading-relaxed">
              Facility, janitorial, supply, and professional services for
              government and commercial clients across {FOOTPRINT_LONG}.
            </p>
            <p className="mt-3">
              SAM.gov Registered · UEI: {UEI} · CAGE: {CAGE}
            </p>
          </div>

          <div>
            <h4 className="mb-3 font-bold text-white">Pages</h4>
            {NAV_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="block py-0.5 transition-colors hover:text-[#A5D6A7]"
              >
                {link.label}
              </Link>
            ))}
            {FOOTER_LINKS.map((link) => (
              <Link key={link.href} href={link.href} className="block py-0.5 transition-colors hover:text-[#A5D6A7]">{link.label}</Link>
            ))}
            <a
              href="/capability-statement.pdf"
              className="block py-0.5 transition-colors hover:text-[#A5D6A7]"
            >
              Capability Statement (PDF)
            </a>
            <Link
              href="/login"
              className="block py-0.5 transition-colors hover:text-[#A5D6A7]"
            >
              Portal Login
            </Link>
          </div>

          <div>
            <h4 className="mb-3 font-bold text-white">Contact</h4>
            <a
              href={PHONE_HREF}
              className="block py-0.5 transition-colors hover:text-[#A5D6A7]"
            >
              {PHONE_DISPLAY}
            </a>
            <a
              href={`mailto:${EMAIL}`}
              className="block break-all py-0.5 transition-colors hover:text-[#A5D6A7]"
            >
              {EMAIL}
            </a>
            <p className="py-0.5">{LOCATION}</p>
          </div>
        </div>

        <div className="mt-8 border-t border-white/20 pt-4 text-sm text-[#93aec6]">
          © {year} iVIbeZ Solutions LLC. All rights reserved.
        </div>
      </div>
    </footer>
  );
}
