import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
import Link from "next/link";
import PublicShell from "../components/public/PublicShell";

export const metadata: Metadata = seoMetadata({title:"Sell Your House, Partner or Invest — Maryland Property Solutions",description:"Connecting Maryland sellers, realtors, and investors: fair cash offers to sell your house as-is, realtor partnership, and managed investment opportunities.",path:"/real-estate-services",keywords:["sell my house fast Maryland","iVIbeZ Solutions","Maryland services"]});

const CARDS = [
  {
    title: "Sellers",
    subtitle: "Sell as-is, on your timeline",
    body: "Looking to sell your home quickly and without hassle? We provide a straightforward cash offer tailored to the value of your property — skip the wait and take the next step toward closing your deal today.",
    items: ["Cash offer, no obligation", "Any condition — no repairs or cleaning", "Flexible closing timeline"],
    href: "/seller",
    img: "/images/property-sellers.webp",
    alt: "Maryland homeowner handing over house keys after selling a house as-is for cash",
    tone: "pillar-blue",
  },
  {
    title: "Realtors",
    subtitle: "A partner for your clients",
    body: "Need properties for your clients? Access exclusive and off-market opportunities and connect with us to find the right homes for their needs — streamlined, reliable, and built around your relationship.",
    items: ["Off-market collaboration", "Fast as-is solutions for clients", "Updates through closing"],
    href: "/realtors",
    img: "/images/property-realtors.webp",
    alt: "Maryland realtor shaking hands with a home seller in a bright modern home",
    tone: "pillar-green",
  },
  {
    title: "Investors",
    subtitle: "Opportunities, managed with discipline",
    body: "Ready to capitalize on lucrative real estate opportunities? Explore properties with strong investment potential and enjoy the benefits of earning consistent returns — with clear documentation at every step.",
    items: ["Portfolio, flip, rent & hold", "Sourced and managed opportunities", "Clear documentation"],
    href: "/investors",
    img: "/images/property-investors.webp",
    alt: "Property investor reviewing Maryland investment charts overlooking apartment buildings",
    tone: "pillar-blue",
  },
] as const;

const BENEFITS = [
  ["1. Fast and Convenient Process", "Skip the waiting and uncertainty of traditional listings — we make cash offers quickly and close on your schedule."],
  ["2. No Repairs or Renovations Needed", "Save time and money by selling your property in its current condition, no matter its state."],
  ["3. No Hidden Fees or Commissions", "Unlike traditional sales, there are no agent commissions or hidden costs, ensuring you keep more of your money."],
  ["4. Personalized Service", "We tailor our process to meet your unique needs, offering guidance and support at every step."],
  ["5. Stress-Free Experience", "Our streamlined process removes the headaches of staging, open houses, and extended negotiations, so you can focus on what matters most."],
] as const;

export default function Page() {
  return (
    <PublicShell>
      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">Property</div>
          <h1>Property solutions for every goal.</h1>
          <p className="lead">
            Connecting sellers, realtors, and investors across Maryland and
            beyond — cash offers, partnership, and managed opportunities,
            handled by one accountable team.
          </p>
          <div className="hero-buttons">
            <Link href="/seller-lead-sheet" className="btn btn-primary">Sell Your Property</Link>
            <Link href="/request-service" className="btn btn-outline-white">Request a Service</Link>
          </div>
        </div>
      </section>

      <section className="section section-services">
        <div className="container">
          <div className="section-head">
            <div className="section-label">Who We Help</div>
            <h2 className="section-title">One team. Three ways to move forward.</h2>
            <p className="section-subtitle">
              Whether you are selling a home, serving a client, or building a
              portfolio, start with the path that fits your goal.
            </p>
          </div>
          <div className="pillars">
            {CARDS.map((c) => (
              <article key={c.title} className={`pillar prop-card ${c.tone}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={c.img} alt={c.alt} width={1200} height={900} loading="lazy" decoding="async" className="prop-card-img" />
                <h3>{c.title}</h3>
                <p className="pillar-subtitle">{c.subtitle}</p>
                <p className="prop-card-body">{c.body}</p>
                <ul>{c.items.map((i) => <li key={i}>{i}</li>)}</ul>
                <Link href={c.href} className="btn btn-primary pillar-btn">Learn More →</Link>
              </article>
            ))}
          </div>

          <div className="prop-referral">
            <div>
              <h2>Know someone thinking of selling?</h2>
              <p>Refer a seller and receive <strong>$500</strong> when the deal is closed. <Link href="/referral-terms" className="text-link on-dark">Referral terms</Link></p>
            </div>
            <Link href="/referral-form" className="btn btn-primary">Refer Someone Today!</Link>
          </div>
        </div>
      </section>

      <section className="section section-soft">
        <div className="container">
          <div className="section-head">
            <div className="section-label">Benefits</div>
            <h2 className="section-title">Benefits of working with us</h2>
          </div>
          <div className="prop-benefits">
            {BENEFITS.map(([t, b]) => (
              <article key={t} className="prop-benefit"><h3>{t}</h3><p>{b}</p></article>
            ))}
          </div>
          <p className="prop-note">
            Have questions? Let&apos;s talk. <Link href="/contact">Contact us today</Link> to discuss your next steps.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="container prop-two">
          <div>
            <h2 className="prop-col-title">How we help</h2>
            <ul className="rule-list">
              <li><strong>For Sellers:</strong> Receive competitive cash offers tailored to your property&apos;s value.</li>
              <li><strong>For Realtors:</strong> Access exclusive listings to better serve your clients.</li>
              <li><strong>For Investors:</strong> Explore profitable real estate opportunities and earn dividends.</li>
            </ul>
          </div>
          <blockquote className="prop-quote">
            “Every property tells a story — let us help you write the next
            chapter with ease and confidence.”
          </blockquote>
          <div>
            <h2 className="prop-col-title">Why choose us?</h2>
            <ul className="rule-list">
              <li><strong>Speed:</strong> Avoid the long wait of traditional listings.</li>
              <li><strong>Transparency:</strong> Clear communication and no hidden fees.</li>
              <li><strong>Expertise:</strong> Professional guidance every step of the way.</li>
            </ul>
          </div>
        </div>
        <div className="container">
          <p className="prop-disclaimer">
            Investment opportunities carry risk; returns are not guaranteed and
            past performance does not predict future results. Review any
            opportunity&apos;s documentation carefully before investing.
          </p>
          <div className="hero-buttons prop-cta">
            <Link href="/contact" className="btn btn-primary">Have Questions?</Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
