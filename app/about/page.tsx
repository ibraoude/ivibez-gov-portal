import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
import Link from "next/link";
import PublicShell from "../components/public/PublicShell";
import { ArmyReserveTrustSection } from "../components/public/ArmyReserveTrust";

export const metadata: Metadata = seoMetadata({title:"About iVIbeZ Solutions — Army Reserve–Owned Maryland Company",description:"Army Reserve–owned iVIbeZ Solutions LLC: property, facility, professional, technology, and government contracting services from Maryland across six states.",path:"/about",keywords:["sell my house fast Maryland","iVIbeZ Solutions","Maryland services"]});

const VALUES: [string, string][] = [
  ["Integrity", "We conduct business with honesty, transparency, and ethical principles. Trust is the foundation of every relationship we build."],
  ["Excellence", "We are committed to delivering high-quality work and continuously improving our services to exceed our clients' expectations."],
  ["Customer Commitment", "Our clients are at the center of everything we do. We listen, communicate openly, and develop solutions that meet their unique needs."],
  ["Reliability", "We do what we say we will do — dependable execution, clear timelines, and accountability from first contact through completion."],
  ["Partnership", "We build long-term relationships with clients, prime contractors, and industry partners, because better outcomes are built together."],
];

export default function AboutPage() {
  return (
    <PublicShell>
      <div className="about-wrap">
        <div>
          <div className="section-label">About iVIbeZ</div>
          <h1>About Us</h1>
          <div className="about-img">{/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/trusted-partner.webp" alt="iVIbeZ Solutions Maryland team partnering with a property and facility services client" width={1200} height={800} loading="lazy" decoding="async" /></div>
          <p style={{ marginTop: 24 }}>Serving Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey.</p>
          <Link href="/contact" className="btn btn-primary">Start a Conversation</Link>
        </div>
        <div>
          <h2>Our Story</h2>
          <p>At iVIbeZ Solutions, we believe every successful project begins with the right partner.</p>
          <p>Founded with a commitment to excellence, integrity, and dependable service, iVIbeZ Solutions has grown into a diversified company serving both government and private-sector clients. From property solutions and project support to professional services, environmental services, and technology solutions, we help our clients solve challenges with confidence.</p>
          <p>No two clients are alike, which is why we take the time to understand each project and deliver solutions tailored to their unique goals. Whether we are supporting a homeowner, a business owner, a commercial organization, or a government agency, our focus remains the same: delivering quality work, building lasting relationships, and creating value through every service we provide.</p>
          <p>As our company continues to grow, so does our commitment to providing dependable, innovative solutions that make a meaningful difference for the people and organizations we serve.</p>
          <h2>Our Mission</h2>
          <p>Our mission is to deliver trusted property, project, and professional services that help individuals, businesses, and government agencies succeed.</p>
          <p>We are committed to providing dependable solutions, exceptional customer service, and high-quality results through integrity, innovation, and accountability. Every project we undertake is an opportunity to build trust, create value, and exceed expectations.</p>
          <h2>Our Vision</h2>
          <p>Our vision is to become a trusted leader in property, project, and professional services by building lasting partnerships and delivering solutions that strengthen businesses, support communities, and drive long-term success.</p>
          <p>We aspire to be recognized for our professionalism, reliability, and commitment to excellence across every industry we serve.</p>
          <h2>Our Core Values</h2>
          <div className="about-values">{VALUES.map(([t, b]) => (<div key={t} className="about-value"><h3>{t}</h3><p>{b}</p></div>))}</div>
        </div>
      </div>
      <ArmyReserveTrustSection />
    </PublicShell>
  );
}
