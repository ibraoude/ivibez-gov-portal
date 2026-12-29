import type { Metadata } from "next";
import Link from "next/link";
import PublicShell from "./components/public/PublicShell";
import { ArmyReserveTrustStrip } from "./components/public/ArmyReserveTrust";
import {
  CAGE,
  EMAIL,
  FOOTPRINT_LONG,
  LOCATION,
  NAICS_PAGES,
  ORGANIZATION_JSON_LD,
  PHONE_DISPLAY,
  PHONE_HREF,
  UEI,
} from "./components/public/content";

export const metadata: Metadata = {
  title: {
    absolute:
      "Sell Your House Fast in Maryland | Property, Facility & Government Services",
  },
  description: "Sell your Maryland house fast and as-is for a fair cash offer — no repairs or obligation. Army Reserve–owned iVIbeZ also provides facility, professional, technology, and SAM.gov-registered government services across MD, DC, VA, DE, PA, and NJ.",
  keywords: ["sell my house fast Maryland","cash offer for house","sell house as-is","property solutions Maryland","janitorial services Maryland","government contracting"],
  alternates: { canonical: "/" },
  openGraph: { type:"website", siteName:"iVIbeZ Solutions LLC", locale:"en_US", url:"/", title:"Sell Your House Fast in Maryland | iVIbeZ Solutions LLC", description:"Fair cash offer for your Maryland home, as-is and no-obligation — plus facility and government services.", images:[{url:"/images/og-ivibez-solutions-maryland-property-facility-services.webp",width:1200,height:630,alt:"iVIbeZ Solutions LLC — sell your Maryland house fast, facility and government services"}] },
  twitter: { card:"summary_large_image", images:["/images/og-ivibez-solutions-maryland-property-facility-services.webp"] },
};

const PILLARS = [
  {
    title: "Property Solutions",
    body: "Real estate, property support, and investment solutions for homeowners, investors, and commercial clients.",
    items: [
      "Residential buying & selling support",
      "Commercial property solutions",
      "Investment property support",
      "Homeowner & seller solutions",
      "Property management coordination",
      "Relocation & property support services",
    ],
    href: "/property-solutions",
    cta: "Explore Property Solutions",
  },
  {
    title: "Facility Solutions",
    body: "Janitorial, building, environmental, and operational support for government and commercial facilities.",
    items: [
      "Janitorial & custodial services",
      "Specialty building services",
      "Environmental & waste support",
      "Facility support & site services",
      "General maintenance support",
      "Government & commercial site support",
    ],
    href: "/facility-solutions",
    cta: "Explore Facility Solutions",
  },
  {
    title: "Government Contracting",
    body: "Prime contract performance and subcontracting support, managed with documented quality assurance and reporting.",
    items: [
      "Prime contract performance",
      "Subcontracting & teaming support",
      "Proposal, RFQ & RFP response support",
      "Contract compliance & documentation",
      "SAM.gov & contractor readiness support",
      "Government facility & operational services",
    ],
    href: "/government-contracting",
    cta: "Explore Government Contracting",
  },
  {
    title: "Professional Services",
    body: "Project, program, business, and operational support that keeps initiatives on schedule and accountable.",
    items: [
      "Project & program management",
      "Business consulting & strategy",
      "Data analytics & reporting",
      "Administrative & operational support",
      "Vendor & contract management",
      "Process improvement & documentation",
    ],
    href: "/services#professional",
    cta: "Explore Professional Services",
  },
  {
    title: "Technology / IT",
    body: "IT support and secure data services, coordinated with chain-of-custody discipline.",
    items: [
      "IT support & technology services",
      "Secure data wiping & media sanitization",
      "IT asset disposition support",
      "Asset tracking & chain-of-custody documentation",
      "Hard drive & SSD destruction coordination",
      "Technology inventory & asset tracking",
    ],
    href: "/services#technology",
    cta: "Explore Technology Services",
  },
] as const;

const AUDIENCES = [
  [
    "Government Agencies",
    "Prime contract performance, subcontracting, facility services, and operational support for federal, state, and local requirements.",
  ],
  [
    "Prime Contractors & Partners",
    "A managed subcontracting and teaming partner for facility, environmental, supply, and professional service requirements.",
  ],
  [
    "Commercial Organizations",
    "Facility, technology, project management, and professional services that support day-to-day operations.",
  ],
  [
    "Businesses",
    "Operational, project, and technology support to improve processes and support sustainable growth.",
  ],
  [
    "Investors & Property Owners",
    "Property, operational, and project solutions focused on long-term value.",
  ],
  [
    "Homeowners & Sellers",
    "Clear, no-obligation options for selling or managing a property, in any condition.",
  ],
] as const;

const STEPS = [
  ["01", "Discover", "We start with your objectives, requirements, site, and timeline — before proposing an approach."],
  ["02", "Plan", "A defined scope, schedule, and delivery plan, with responsibilities and reporting agreed up front."],
  ["03", "Execute", "Work delivered as prime contractor with qualified partners, managed and quality-checked by iVIbeZ."],
  ["04", "Deliver", "Clear communication, documented completion, and follow-up through close-out."],
] as const;

const RESOURCES = [
  {
    kicker: "Capability Statement",
    title: "Our capabilities, on one document",
    body: "Registration data, core competencies, and NAICS codes for contracting officers and teaming partners.",
    href: "/capability-statement.pdf",
    cta: "Download the PDF",
  },
  {
    kicker: "NAICS Guide",
    title: "Facility services by NAICS code",
    body: "How our registered NAICS capabilities map to janitorial, facility, environmental, and supply requirements.",
    href: "/government-contracting",
    cta: "View NAICS capabilities",
  },
  {
    kicker: "Resources / FAQ",
    title: "Answers before you reach out",
    body: "Common questions about selling a property, partnering with iVIbeZ, timelines, and how engagements work.",
    href: "/faq",
    cta: "Read the FAQ",
  },
] as const;



export default function HomePage() {
  return (
    <PublicShell>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(ORGANIZATION_JSON_LD) }}
      />

      {/* Hero — full-width image, overlay copy */}
      <section className="hero">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="hero-banner" src="/images/ivibez-solutions-maryland-office-hero.webp" alt="iVIbeZ Solutions LLC Maryland office — sell your house fast, property, facility and government services" width={1450} height={322} fetchPriority="high" decoding="async" />
        <div className="hero-inner">
          <div className="section-label on-dark">iVIbeZ Solutions LLC — {LOCATION}</div>
          <h1 className="hero-title">Property. Projects.<br />Professional Services.</h1>
          <p className="hero-subtitle">
            Integrated property, facility, professional, technology, and government
            solutions for homeowners, businesses, commercial organizations, and
            government agencies across {FOOTPRINT_LONG}.
          </p>
          <div className="hero-buttons">
            <Link href="/contact" className="btn btn-primary btn-lg">Start a Conversation</Link>
            <Link href="/seller" className="btn btn-outline-white btn-lg">Sell Your House Fast</Link>
            <Link href="/services" className="btn btn-outline-white btn-lg">Explore Services</Link>
          </div>
        </div>
        <div className="hero-reg-strip">
          <div className="container"><b>SAM.gov Registered</b> · UEI {UEI} · CAGE {CAGE}</div>
        </div>
      </section>

      {/* Army Reserve owner trust */}
      <ArmyReserveTrustStrip />

      {/* Services — five pillars */}
      <section className="section section-services">
        <div className="container">
          <div className="section-head">
            <div className="section-label">What We Do</div>
            <h2 className="section-title">Five service lines, one accountable partner.</h2>
            <p className="section-subtitle">
              From a single property to a multi-site facility requirement,
              iVIbeZ manages the work end to end — scope, scheduling, quality
              assurance, and reporting.
            </p>
          </div>
          <div className="pillars">
            {PILLARS.map((p, i) => (
              <article key={p.title} className={`pillar ${i % 2 ? "pillar-green" : "pillar-blue"}`}>
                <h3>{p.title}</h3>
                <p className="pillar-subtitle">{p.body}</p>
                <ul>
                  {p.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <Link href={p.href} className="btn btn-primary pillar-btn">
                  → {p.cta}
                </Link>
              </article>
            ))}
            <article className="pillar pillar-green pillar-cta">
              <h3>Not sure where to start?</h3>
              <p>
                Tell us the requirement — property, facility, or contract —
                and we will point you to the right service line and next step.
              </p>
              <Link href="/contact" className="btn btn-primary pillar-btn">
                → Start a Conversation
              </Link>
            </article>
          </div>
        </div>
      </section>

      {/* Who we serve */}
      <section className="section section-soft" id="who-we-serve">
        <div className="container">
          <div className="section-head">
            <div className="section-label">Who We Serve</div>
            <h2 className="section-title">Built for public and private clients alike.</h2>
          </div>
          <div className="serve-grid">
            <div className="serve-media">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/images/who-we-serve.webp"
                alt="Maryland homeowners selling a house, property managers, government facilities officers, and business owners served by iVIbeZ Solutions"
                width={1600}
                height={900}
                loading="lazy"
                decoding="async"
              />
            </div>
            <div className="serve-list">
              {AUDIENCES.map(([title, body]) => (
                <div key={title} className="serve-row">
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* How we work */}
      <section className="section">
        <div className="container">
          <div className="section-head">
            <div className="section-label">How We Work</div>
            <h2 className="section-title">A disciplined path from requirement to delivery.</h2>
          </div>
          <div className="process-grid">
            {STEPS.map(([num, title, body]) => (
              <div key={num} className="process-step">
                <div className="process-number">{num}</div>
                <h3 className="process-step-title">{title}</h3>
                <p className="process-step-body">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Government panel */}
      <section className="section section-navy">
        <div className="container">
          <div className="gov-panel">
            <div>
              <div className="section-label on-dark">Government Contracting</div>
              <h2 className="section-title-white">
                Registered, ready, and accountable as prime.
              </h2>
              <p className="lead">
                iVIbeZ Solutions LLC is registered in SAM.gov and pursues
                federal, state, and local requirements as prime contractor —
                managing the contract, scheduling, quality assurance, and
                reporting, with qualified subcontractor partners performing
                on-site work.
              </p>
              <div className="gov-actions">
                <a href="/capability-statement.pdf" className="btn btn-primary">
                  Download Capability Statement
                </a>
                <Link href="/government-contracting" className="btn btn-outline-white">
                  Government Contracting
                </Link>
              </div>
            </div>
            <div>
              <table className="reg-table"><caption className="sr-only">Government registration details</caption>
                <tbody>
                  <tr>
                    <th scope="row">Legal name</th>
                    <td>iVIbeZ Solutions LLC</td>
                  </tr>
                  <tr>
                    <th scope="row">SAM.gov</th>
                    <td>Registered</td>
                  </tr>
                  <tr>
                    <th scope="row">UEI</th>
                    <td>{UEI}</td>
                  </tr>
                  <tr>
                    <th scope="row">CAGE</th>
                    <td>{CAGE}</td>
                  </tr>
                  <tr>
                    <th scope="row">Location</th>
                    <td>{LOCATION}</td>
                  </tr>
                </tbody>
              </table>
              <div className="naics-links">
                {NAICS_PAGES.map((n) => (
                  <Link key={n.code} href={`/naics-${n.code}`}>
                    <b>{n.code}</b>
                    <span>{n.description}</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Resources */}
      <section className="section">
        <div className="container">
          <div className="section-head">
            <div className="section-label">Insights &amp; Resources</div>
            <h2 className="section-title">Start with the essentials.</h2>
          </div>
          <div className="resource-grid">
            {RESOURCES.map((r) => (
              <article key={r.title} className="resource-card">
                <div className="kicker">{r.kicker}</div>
                <h3>{r.title}</h3>
                <p>{r.body}</p>
                {r.href.endsWith(".pdf") ? (
                  <a href={r.href} className="text-link">
                    {r.cta} →
                  </a>
                ) : (
                  <Link href={r.href} className="text-link">
                    {r.cta} →
                  </Link>
                )}
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* CTA band */}
      <section className="cta-band">
        <div className="container cta-band-inner">
          <div>
            <h2>Ready to discuss your property, project, or requirement?</h2>
            <p>
              Share the scope, site, and timeline — we will respond with clear
              next steps.
            </p>
          </div>
          <Link href="/contact" className="btn btn-primary btn-lg">
            Start a Conversation
          </Link>
        </div>
      </section>

      {/* Contact strip */}
      <section className="contact-strip">
        <div className="container contact-cols">
          <div className="contact-col">
            <h3>Call</h3>
            <a href={PHONE_HREF}>{PHONE_DISPLAY}</a>
            <p className="sub">Monday–Friday, 8 AM–6 PM EST</p>
          </div>
          <div className="contact-col">
            <h3>Email</h3>
            <a href={`mailto:${EMAIL}`}>{EMAIL}</a>
            <p className="sub">Contracting and general inquiries</p>
          </div>
          <div className="contact-col">
            <h3>Location</h3>
            <p>{LOCATION}</p>
            <p className="sub">Serving MD · DE · VA · DC · PA · NJ</p>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
