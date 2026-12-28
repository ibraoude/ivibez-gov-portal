import type { Metadata } from "next";
import Link from "next/link";
import PublicShell from "../components/public/PublicShell";
import ServiceCards from "../components/public/ServiceCards";
import "../seller-lead-sheet/seller-lead.css";

const DESCRIPTION = "Real estate services and government contracting support from iVIbeZ Solutions LLC — SAM.gov registered, UEI FBS8CKY5EDS5, CAGE 19VS8. Janitorial, facility support, paper supplies, secure data destruction, and professional services across MD, DE, VA, DC, PA, and NJ.";

export const metadata: Metadata = {
  title: "Our Services",
  description: DESCRIPTION,
  alternates: { canonical: "/services" },
  openGraph: { title: "Our Services | iVIbeZ Solutions LLC", description: DESCRIPTION, url: "/services" },
};

const REAL_ESTATE: [string, string, string][] = [
  ["CORE", "Property Acquisition", "Targeted sourcing and evaluation of commercial opportunities, including diligence support and acquisition coordination."],
  ["STRATEGY", "Investment Advisory", "Market perspective, portfolio planning, and risk-aware guidance to support investment decisions and long-term value."],
  ["OPERATIONS", "Property Management", "Coordination support across tenants, maintenance workflows, and reporting to strengthen operational consistency."],
  ["DELIVERY", "Development Services", "Project support from planning through execution — helping align timelines, scope, vendors, and performance milestones."],
  ["LEASING", "Leasing Services", "Support for tenant and landlord processes, including documentation workflows and coordination across stakeholders."],
  ["OVERSIGHT", "Asset Management", "Performance-focused portfolio oversight to reduce inefficiencies, strengthen execution, and improve asset outcomes."],
];
const GOVERNMENT: [string, string, string][] = [
  ["COMPLIANCE", "Contract Management", "End-to-end contract coordination including documentation support, performance tracking, and structured reporting."],
  ["DELIVERY", "Construction Services", "Support for facility improvements, renovation coordination, and project execution aligned with agency standards."],
  ["FACILITIES", "Facility Services", "Operational support services for government properties and installations — designed for reliability and readiness."],
  ["PRO SERVICES", "Professional Services", "Consulting and project coordination to support agency requirements, procurement alignment, and execution planning."],
];

export default function ServicesPage() {
  return (
    <PublicShell>
      <section className="svc-green-hero">
        <h1>Our Services</h1>
        <p>iVIbeZ Solutions delivers mission-ready support across real estate operations and government contracting services. We align scope, compliance, and execution to help agencies and partners procure with confidence.</p>
        <div className="sl-actions" style={{ justifyContent: "center" }}>
          <Link href="/government-contracting" className="sl-btn sl-btn-green">Government Contracting</Link>
          <Link href="/real-estate-services" className="sl-btn">Real Estate Services</Link>
        </div>
      </section>
      <div className="trust-strip">
        <span>SAM.gov Registered</span><span>Documentation &amp; Compliance Support</span>
        <span>24–48 Hour Response</span><span>Multi-State Coverage</span>
      </div>

      <section className="svc-section">
        <h2>Real Estate Services</h2>
        <p className="sub">Commercial property support for owners, investors, and partners — structured, data-informed, and execution-focused.</p>
        <div className="svc-cards">
          {REAL_ESTATE.map(([badge, title, body]) => (
            <div key={title} className="svc-card"><span className="badge">{badge}</span><h3>{title}</h3><p>{body}</p></div>
          ))}
        </div>
        <p style={{ textAlign: "center", marginTop: 34 }}>
          <Link href="/seller-lead-sheet" className="btn btn-primary btn-sm">Sell Your Property</Link>{" "}
          <Link href="/property-solutions" className="btn btn-secondary btn-sm">Learn More</Link>
        </p>
      </section>

      <section className="svc-section">
        <h2>Government Contracting</h2>
        <p className="sub">SAM.gov-registered contractor supporting federal, state, and local agencies. We help align requirements to NAICS-coded capabilities, provide documentation promptly, and deliver services with compliance, reporting, and operational discipline. UEI FBS8CKY5EDS5 · CAGE 19VS8.</p>
        <div className="svc-cards">
          {GOVERNMENT.map(([badge, title, body]) => (
            <div key={title} className="svc-card"><span className="badge green">{badge}</span><h3>{title}</h3><p>{body}</p></div>
          ))}
        </div>
        <p style={{ textAlign: "center", marginTop: 34 }}>
          <Link href="/government-contracting" className="btn btn-primary">View NAICS Services</Link>{" "}
          <a href="/capability-statement.pdf" className="btn btn-secondary">Capability Statement (PDF)</a>
        </p>
      </section>

      <section className="svc-section" style={{ paddingBottom: 80 }}>
        <h2>Facility &amp; Professional Services by NAICS</h2>
        <p className="sub">Janitorial, facility support, paper supplies, secure data destruction, waste collection support, and professional &amp; data services — delivered as prime with subcontractor partners, managed end to end by iVIbeZ across Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey.</p>
        <ServiceCards />
      </section>
    </PublicShell>
  );
}
