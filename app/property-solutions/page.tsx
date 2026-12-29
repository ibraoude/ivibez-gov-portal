import Link from "next/link";
import PublicShell from "../components/public/PublicShell";
import { pageMetadata } from "../components/public/PublicPage";

export const metadata = pageMetadata("property-solutions");

const CARDS = [
  ["Residential Buying Assistance", "Helping buyers navigate each stage of purchasing a home with confidence.", ["Goal & budget review", "Property search support", "Offer-to-close coordination"]],
  ["Residential Selling Assistance", "Professional support to position, market, and sell your property effectively.", ["As-is cash offers", "Pricing guidance", "Flexible timelines"]],
  ["Commercial Property Solutions", "Supporting business owners and investors with commercial real estate needs.", ["Acquisition support", "Lease & space coordination", "Portfolio review"]],
  ["Investment Property Support", "Helping investors identify opportunities aligned with their financial goals.", ["Flip & hold opportunities", "Off-market access", "Documented partnerships"]],
  ["Property Management Coordination", "Connecting owners with dependable support to protect and maximize property value.", ["Vendor coordination", "Maintenance scheduling", "Owner reporting"]],
  ["Homeowner & Seller Solutions", "Helping homeowners explore practical options tailored to their circumstances.", ["Inherited & distressed homes", "$500 referral reward", "No-obligation evaluation"]],
] as const;

const CHIPS = ["Homebuyers", "First-Time Buyers", "Homeowners", "Sellers", "Investors", "Property Owners", "Business Owners", "Commercial Clients"];

export default function Page() {
  return (
    <PublicShell>
      <section className="section rich-intro">
        <div className="container rich-split">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="rich-img" src="/images/property-hero.webp" alt="Maryland model home, keys, and property documents reviewed with iVIbeZ Solutions property team" width={1200} height={572} loading="lazy" decoding="async" />
          <div>
            <div className="section-label">Property Solutions</div>
            <h1 className="section-title">Helping You Make Confident Property Decisions</h1>
            <p className="section-subtitle">
              Buying, selling, or managing property is one of life&apos;s most important investments.
              Our team works closely with homeowners, investors, commercial clients, and organizations
              to provide personalized property solutions focused on long-term value and peace of mind.
            </p>
            <p className="section-subtitle" style={{ marginTop: 16 }}>
              Whether you need guidance through a transaction or support managing real estate assets,
              we are committed to delivering professional service with integrity, transparency, and care.
            </p>
            <div className="hero-buttons" style={{ marginTop: 28 }}>
              <Link href="/contact" className="btn btn-primary">→ Talk to Our Team</Link>
              <Link href="/real-estate-services" className="btn btn-primary">→ Learn More</Link>
            </div>
          </div>
        </div>
      </section>

      <section className="section section-services">
        <div className="container">
          <div className="section-head" style={{ margin: "0 auto 48px", textAlign: "center" }}>
            <div className="section-label" style={{ justifyContent: "center" }}>Our Services</div>
            <h2 className="section-title">Property Solutions Designed Around You</h2>
            <p className="section-subtitle" style={{ margin: "0 auto" }}>
              From residential property needs to investment and commercial opportunities, our services
              are designed to support every stage of property ownership.
            </p>
          </div>
          <div className="pillars">
            {CARDS.map(([title, body, bullets], i) => (
              <article key={title} className={`pillar${i % 2 ? " pillar-green" : ""}`}>
                <h3>{title}</h3>
                <p className="prop-card-body">{body}</p>
                <ul>{bullets.map((b) => <li key={b}>{b}</li>)}</ul>
              </article>
            ))}
          </div>
          <div className="prop-referral">
            <div>
              <h2>Sellers, realtors &amp; investors — start here</h2>
              <p>Cash offers for sellers, partnership for realtors, managed opportunities for investors. Refer a seller and earn $500 at closing. <Link href="/referral-terms" className="text-link on-dark">Referral terms</Link></p>
            </div>
            <div className="hero-buttons">
              <Link href="/seller" className="btn btn-primary">Sellers</Link>
              <Link href="/realtors" className="btn btn-outline-white">Realtors</Link>
              <Link href="/investors" className="btn btn-outline-white">Investors</Link>
            </div>
          </div>
        </div>
      </section>

      <section className="section rich-chips">
        <div className="container">
          <div className="section-head" style={{ margin: "0 auto 40px", textAlign: "center" }}>
            <div className="section-label" style={{ justifyContent: "center" }}>Who We Serve</div>
            <h2 className="section-title">Supporting Every Stage of Property Ownership</h2>
            <p className="section-subtitle" style={{ margin: "0 auto" }}>
              We serve individuals, families, investors, and organizations looking for dependable
              property guidance and support.
            </p>
          </div>
          <div className="chip-grid">{CHIPS.map((c) => <span key={c} className="chip">{c}</span>)}</div>
          <div className="hero-buttons prop-cta">
            <Link href="/seller-lead-sheet" className="btn btn-primary">Get My Free Property Evaluation</Link>
            <Link href="/request-service" className="btn btn-outline">Request a Service</Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
