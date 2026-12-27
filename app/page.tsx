import type { Metadata } from "next";
import Link from "next/link";
import PublicShell, {
  btnDark,
  btnGhost,
  btnPrimary,
  eyebrow,
  heroSection,
  sectionHeading,
  sectionSub,
  wrap,
} from "./components/public/PublicShell";
import ServiceCards from "./components/public/ServiceCards";
import CompanyPanel, {
  CheckList,
  registrationRows,
} from "./components/public/CompanyPanel";
import {
  CAGE,
  FOOTPRINT_LONG,
  FOOTPRINT_SHORT,
  ORGANIZATION_JSON_LD,
  UEI,
} from "./components/public/content";

const DESCRIPTION =
  "iVIbeZ Solutions LLC — SAM.gov registered janitorial, facility support, paper supplies, secure data destruction, and professional services in MD, DE, VA, DC, PA, and NJ. UEI FBS8CKY5EDS5, CAGE 19VS8.";

export const metadata: Metadata = {
  title: {
    absolute:
      "iVIbeZ Solutions LLC | Janitorial, Facility Support & Government Contracting",
  },
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title:
      "iVIbeZ Solutions LLC | Janitorial, Facility Support & Government Contracting",
    description: DESCRIPTION,
    url: "/",
  },
};

export default function HomePage() {
  return (
    <PublicShell>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(ORGANIZATION_JSON_LD),
        }}
      />

      <section className={`${heroSection} pb-16 pt-[72px]`}>
        <div className={wrap}>
          <div className={eyebrow}>SAM.gov Registered · Glen Burnie, Maryland</div>
          <h1 className="mb-4 mt-3 max-w-3xl text-4xl font-bold leading-[1.12] sm:text-5xl">
            Facility services, managed with accountability.
          </h1>
          <p className="max-w-3xl text-lg text-[#d6e6f2]">
            iVIbeZ Solutions LLC provides janitorial, facility support, paper
            supplies, secure data destruction, and professional &amp; data
            services to government and commercial clients — as prime
            contractor, with vetted subcontractor partners performing on-site
            work under our management.
          </p>
          <div className="mt-7 flex flex-wrap gap-3.5">
            <Link href="/contact" className={btnPrimary}>
              Request a Quote
            </Link>
            <a href="/capability-statement.pdf" className={btnGhost}>
              Download Capability Statement
            </a>
          </div>
          <div className="mt-8 flex flex-wrap gap-2.5 text-sm">
            {[`UEI: ${UEI}`, `CAGE: ${CAGE}`, "OSHA 30", FOOTPRINT_SHORT].map(
              (badge) => (
                <span
                  key={badge}
                  className="rounded-full border border-white/25 bg-white/10 px-3 py-1.5"
                >
                  {badge}
                </span>
              ),
            )}
          </div>
        </div>
      </section>

      <section className="py-14">
        <div className={wrap}>
          <h2 className={sectionHeading}>What we do</h2>
          <p className={sectionSub}>
            One accountable point of contact for the services your facility
            depends on every day.
          </p>
          <ServiceCards />
        </div>
      </section>

      <section className="pb-14">
        <div className={`${wrap} grid items-start gap-9 lg:grid-cols-[1.2fr_0.8fr]`}>
          <div>
            <h2 className={sectionHeading}>Prime contractor. Managed delivery.</h2>
            <p className={sectionSub}>
              iVIbeZ serves as prime contractor: we manage the contract,
              scheduling, quality assurance, and reporting, while qualified
              subcontractor partners perform on-site work. You get a single
              accountable partner and clear communication from award through
              completion.
            </p>
            <CheckList
              items={[
                "Contract management, scheduling, and QA by iVIbeZ",
                "OSHA 30–trained leadership",
                "Clear reporting and responsive communication",
                `Service footprint: ${FOOTPRINT_LONG}`,
              ]}
            />
            <Link href="/government-contracting" className={btnDark}>
              Government Contracting
            </Link>
          </div>
          <CompanyPanel title="Company snapshot" rows={registrationRows} />
        </div>
      </section>

      <section className="pb-14">
        <div className={wrap}>
          <div className="flex flex-wrap items-center justify-between gap-6 rounded-[18px] bg-gradient-to-br from-[#0d4a5c] to-[#0e7c86] p-9 text-white">
            <div>
              <h2 className="text-3xl font-bold">Have a requirement?</h2>
              <p className="mt-1.5 text-[#d9f2f3]">
                Tell us the site, scope, and timeline — we will respond with
                next steps.
              </p>
            </div>
            <Link href="/contact" className={btnGhost}>
              Contact iVIbeZ
            </Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
