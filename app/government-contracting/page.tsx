import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
import Link from "next/link";
import PublicShell from "../components/public/PublicShell";
import CompanyPanel, {
  CheckList,
  registrationRows,
} from "../components/public/CompanyPanel";
import {
  EMAIL,
  NAICS_CODES,
  NAICS_PAGES,
  ORGANIZATION_JSON_LD,
} from "../components/public/content";

const DESCRIPTION =
  "SAM.gov registered prime contractor. UEI FBS8CKY5EDS5, CAGE 19VS8. Primary NAICS 561210, plus 39 additional SAM-registered codes. Download our capability statement.";

export const metadata: Metadata = seoMetadata({title:"Government Contracting — SAM.gov Registered, UEI FBS8CKY5EDS5",description:"SAM.gov-registered prime contractor for facility, janitorial, waste, paper supplies, and professional services. UEI FBS8CKY5EDS5, CAGE 19VS8, serving MD, DC, VA, DE, PA, and NJ.",path:"/government-contracting",keywords:["sell my house fast Maryland","iVIbeZ Solutions","Maryland services"]});

export default function GovernmentContractingPage() {
  return (
    <PublicShell>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(ORGANIZATION_JSON_LD),
        }}
      />

      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">Government Contracting</div>
          <h1>Ready to support your mission.</h1>
          <p className="lead">
            iVIbeZ Solutions LLC is registered in SAM.gov and pursues federal,
            state, and local requirements across the Mid-Atlantic as prime
            contractor with subcontractor partners.
          </p>
          <div className="hero-buttons">
            <a href="/capability-statement.pdf" className="btn btn-primary">
              Download Capability Statement (PDF)
            </a>
            <Link href="/contact-us-gov" className="btn btn-outline-white">
              Contracting Inquiries
            </Link>
          </div>
        </div>
      </section>

      <section className="page-body">
        <div className="container grid items-start gap-14 lg:grid-cols-[1.25fr_0.75fr]">
          <div>
            <div className="prose-block">
              <h2>Core competencies</h2>
              <CheckList
                items={[
                  "Janitorial and custodial services for government facilities",
                  "Facility support and operations assistance",
                  "Paper and janitorial supply delivery",
                  "Secure data destruction coordination",
                  "Waste collection support",
                  "Professional, financial management, and data services",
                  "Landscaping and grounds services",
                  "Commercial and institutional building construction support through licensed partners",
                  "Real estate support activities",
                ]}
              />
            </div>
            <div className="prose-block">
              <h2>Differentiators</h2>
              <CheckList
                items={[
                  "Prime-contractor accountability: contract management, scheduling, QA, and reporting handled by iVIbeZ",
                  "OSHA 30–trained leadership",
                  "Responsive, direct communication with decision-makers",
                  "Mid-Atlantic footprint: MD, DE, VA, DC, PA, and NJ",
                ]}
              />
            </div>
          </div>

          <CompanyPanel title="Registration data" rows={registrationRows} />
        </div>
      </section>

      <section className="section section-soft" style={{ paddingTop: 72 }}>
        <div className="container">
          <div className="section-head">
            <div className="section-label">NAICS Codes</div>
            <h2 className="section-title">Capabilities by NAICS code.</h2>
            <p className="section-subtitle">
              Select a code for detail on how we deliver that requirement.
            </p>
          </div>
          <div className="naics-grid">
            {NAICS_PAGES.map((row) => (
              <Link key={row.code} href={`/naics-${row.code}`} className="naics-card">
                <div className="naics-code">NAICS {row.code}</div>
                <h3
                  style={{
                    fontSize: 18,
                    fontWeight: 700,
                    color: "#0A1F44",
                    margin: "8px 0 0",
                  }}
                >
                  {row.description}
                </h3>
              </Link>
            ))}
          </div>

          <div className="prose-block" style={{ marginTop: 48 }}>
            <h2>Full SAM.gov-registered NAICS list</h2>
            <p>
              Primary NAICS 561210, plus 39 additional codes registered in
              SAM.gov. Codes with a detail page above are linked from the
              cards; the full registered list is:
            </p>
            <ul className="rule-list">
              {NAICS_CODES.map((row) => (
                <li key={row.code}>
                  <strong>{row.code}</strong>
                  {row.code === "561210" ? " (primary)" : ""} — {row.description}
                </li>
              ))}
            </ul>
          </div>
          <p style={{ marginTop: 40, fontSize: 15, color: "#3d4a63" }}>
            For our full capability statement,{" "}
            <a href="/capability-statement.pdf" className="text-link">
              download the PDF
            </a>{" "}
            or email{" "}
            <a href={`mailto:${EMAIL}`} className="text-link">
              {EMAIL}
            </a>
            .
          </p>
        </div>
      </section>
    </PublicShell>
  );
}
