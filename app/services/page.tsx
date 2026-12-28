import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
import type { ReactNode } from "react";
import Link from "next/link";
import PublicShell from "../components/public/PublicShell";
import ServiceCards from "../components/public/ServiceCards";

const DESCRIPTION =
  "Property, facility, professional, technology, and government contracting services from iVIbeZ Solutions LLC — SAM.gov registered, UEI FBS8CKY5EDS5, CAGE 19VS8, serving MD, DE, VA, DC, PA, and NJ.";

export const metadata: Metadata = seoMetadata({title:"Property, Facility, Professional & Government Services in Maryland",description:"Sell your house fast, facility and janitorial services, professional and technology support, and SAM.gov-registered government contracting across MD, DC, VA, DE, PA, and NJ.",path:"/services",keywords:["sell my house fast Maryland","iVIbeZ Solutions","Maryland services"]});

const PROPERTY: [string, string, string][] = [
  ["Property Solutions", "Property Acquisition & Sales Support", "Sourcing, evaluation, and coordination support for residential and commercial property transactions."],
  ["Property Solutions", "Investment Support", "Market perspective and risk-aware guidance to support investment decisions and long-term value."],
  ["Property Solutions", "Property Management Coordination", "Coordination across tenants, maintenance workflows, and reporting to strengthen operational consistency."],
  ["Real Estate Services", "Seller Solutions", "As-is purchase options for homeowners in any condition — no repairs, no obligation."],
  ["Real Estate Services", "Realtor & Investor Partnerships", "Off-market collaboration and managed opportunities for realtors and investors."],
  ["Property Solutions", "Development & Leasing Support", "Project and documentation support from planning through execution and tenant placement."],
];

const PROFESSIONAL: [string, string, string][] = [
  ["Professional Services", "Project & Program Management", "Planning, scheduling, vendor coordination, and milestone reporting that keep initiatives accountable."],
  ["Professional Services", "Business Consulting & Strategy", "Operational assessment and practical strategy for growing organizations."],
  ["Professional Services", "Data Analytics & Reporting", "Financial management and data analysis support, with clear, decision-ready reporting."],
  ["Professional Services", "Administrative & Operational Support", "Documentation, process improvement, and day-to-day operational assistance."],
  ["Professional Services", "Vendor & Contract Management", "Coordination of vendors and subcontractors against scope, schedule, and quality standards."],
  ["Professional Services", "Compliance & Documentation", "Structured documentation support aligned to contract and agency requirements."],
];

const TECHNOLOGY: [string, string, string][] = [
  ["Technology / IT", "IT Support & Technology Services", "Practical technology support and consulting for offices and facilities."],
  ["Technology / IT", "Secure Data Destruction", "Secure data wiping, media sanitization, and drive destruction coordination through qualified partners."],
  ["Technology / IT", "IT Asset Disposition", "Retirement and disposition support for end-of-life technology assets."],
  ["Technology / IT", "Asset Tracking & Chain of Custody", "Inventory, asset tracking, and chain-of-custody documentation from pickup to completion."],
];

const GOVERNMENT: [string, string, string][] = [
  ["Government Contracting", "Prime Contract Performance", "End-to-end contract management — scheduling, QA, and reporting — as the accountable prime."],
  ["Government Contracting", "Subcontracting & Teaming", "Managed support to prime contractors across facility, environmental, and supply requirements."],
  ["Facility Solutions", "Facility & Janitorial Services", "Operational support for government and commercial properties, designed for reliability and readiness."],
  ["Government Contracting", "Proposal & Compliance Support", "RFQ/RFP response support, documentation, and performance tracking."],
];

function ServiceSection({
  id,
  eyebrow,
  title,
  sub,
  cards,
  children,
}: {
  id?: string;
  eyebrow: string;
  title: string;
  sub: string;
  cards: [string, string, string][];
  children?: ReactNode;
}) {
  return (
    <section className="svc-section" id={id}>
      <div className="section-label">{eyebrow}</div>
      <h2>{title}</h2>
      <p className="sub">{sub}</p>
      <div className="svc-cards">
        {cards.map(([kicker, cardTitle, body]) => (
          <div key={cardTitle} className="svc-card">
            <div className="kicker">{kicker}</div>
            <h3>{cardTitle}</h3>
            <p>{body}</p>
          </div>
        ))}
      </div>
      {children}
    </section>
  );
}

export default function ServicesPage() {
  return (
    <PublicShell>
      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">Services</div>
          <h1>Property, facility, professional, technology, and government services.</h1>
          <p className="lead">
            iVIbeZ Solutions aligns scope, compliance, and execution across
            real estate operations and government contracting — so agencies,
            businesses, and property owners can engage with confidence.
          </p>
          <div className="hero-buttons">
            <Link href="/government-contracting" className="btn btn-primary">
              Government Contracting
            </Link>
            <Link href="/property-solutions" className="btn btn-outline-white">
              Property Solutions
            </Link>
          </div>
        </div>
      </section>
      <div className="trust-strip">
        <span>SAM.gov Registered</span>
        <span>UEI FBS8CKY5EDS5 · CAGE 19VS8</span>
        <span>Documentation &amp; Compliance Support</span>
        <span>Serving MD · DE · VA · DC · PA · NJ</span>
      </div>

      <ServiceSection
        eyebrow="Property"
        title="Property & Real Estate Services"
        sub="Commercial and residential property support for owners, sellers, investors, and partners — structured, data-informed, and execution-focused."
        cards={PROPERTY}
      >
        <p style={{ margin: "8px 0 0", display: "flex", gap: 14, flexWrap: "wrap" }}>
          <Link href="/seller-lead-sheet" className="btn btn-primary">
            Sell Your Property
          </Link>
          <Link href="/real-estate-services" className="btn btn-outline">
            Real Estate Services
          </Link>
        </p>
      </ServiceSection>

      <ServiceSection
        id="professional"
        eyebrow="Professional"
        title="Professional Services"
        sub="Project, program, business, and operational support from experienced professionals — including financial management and data analysis."
        cards={PROFESSIONAL}
      >
        <p style={{ margin: "8px 0 0", display: "flex", gap: 14, flexWrap: "wrap" }}>
          <Link href="/request-service?service=Professional%20Services" className="btn btn-primary">Request Professional Services</Link>
          <Link href="/login" className="btn btn-outline">Log in to track</Link>
          <Link href="/signup" className="btn btn-outline">Sign up</Link>
        </p>
        <p style={{marginTop:10}}>No account needed — submit the public form and we reply by email. Create an account only if you want to track your request online.</p>
      </ServiceSection>

      <ServiceSection
        id="technology"
        eyebrow="Technology"
        title="Technology / IT Services"
        sub="IT support and secure data services, coordinated through qualified partners with documented chain of custody."
        cards={TECHNOLOGY}
      />

      <ServiceSection
        eyebrow="Government & Facility"
        title="Government Contracting & Facility Solutions"
        sub="SAM.gov-registered contractor supporting federal, state, and local agencies. We align requirements to NAICS-coded capabilities, provide documentation promptly, and deliver with compliance, reporting, and operational discipline."
        cards={GOVERNMENT}
      >
        <p style={{ margin: "8px 0 0", display: "flex", gap: 14, flexWrap: "wrap" }}>
          <Link href="/government-contracting" className="btn btn-primary">
            View NAICS Services
          </Link>
          <a href="/capability-statement.pdf" className="btn btn-outline">
            Capability Statement (PDF)
          </a>
        </p>
      </ServiceSection>

      <section className="svc-section" style={{ paddingBottom: 96 }}>
        <div className="section-label">By NAICS Code</div>
        <h2>Facility &amp; Professional Services by NAICS</h2>
        <p className="sub">
          Janitorial, facility support, paper supplies, secure data
          destruction, waste collection support, and professional &amp; data
          services — delivered as prime with subcontractor partners, managed
          end to end by iVIbeZ.
        </p>
        <ServiceCards />
      </section>
    </PublicShell>
  );
}
