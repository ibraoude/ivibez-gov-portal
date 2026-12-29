import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import PublicShell from "./PublicShell";
import LeadForm from "./LeadForm";
import { PAGES, type PublicPageData } from "./pages-data";
import { PAGE_EXTRAS, naicsExtras } from "./page-extras";
import JsonLd from "./JsonLd";
import { seoMetadata, breadcrumbJsonLd, serviceJsonLd, faqJsonLd, SELLER_FAQS } from "@/lib/seo";

const SEO: Record<string,{title:string;description:string;keywords:string[];image?:string;imageAlt?:string}> = {
 seller:{title:"Sell Your House Fast in Maryland — Cash Offer, As-Is",description:"Sell your Maryland house fast and as-is for a fair, no-obligation cash offer. No repairs, cleaning, commissions, or hidden fees. Inherited, vacant, rental, and distressed homes welcome.",keywords:["sell my house fast Maryland","cash offer for my house","sell house as-is Maryland","we buy houses Maryland","sell inherited house Maryland","sell house without repairs"],image:"/images/property-sellers.webp",imageAlt:"Maryland homeowner reviewing a fair cash offer to sell a house as-is"},
 "seller-lead-sheet":{title:"Free Cash Offer for Your Maryland House — Seller Intake",description:"Get a free, confidential, no-obligation cash offer for your Maryland house in five short steps. Sell as-is in any condition on your timeline.",keywords:["free cash offer house Maryland","sell house fast","as-is home evaluation"],image:"/images/property-sellers.webp",imageAlt:"Seller requesting a free cash offer for a Maryland home"},
 realtors:{title:"Realtor Partnerships — As-Is & Off-Market Property Solutions in Maryland",description:"Partner with iVIbeZ on off-market properties and fast as-is solutions for Maryland listings that need repairs or a flexible closing.",keywords:["realtor partner Maryland","off-market properties Maryland","as-is listing solution"]},
 investors:{title:"Property Investment Opportunities in Maryland, DC & Virginia",description:"Flip, rent-and-hold, and portfolio property opportunities across Maryland, DC, and Virginia, matched to your strategy with documented terms.",keywords:["property investment Maryland","investment properties DC Virginia","buy and hold Maryland"]},
 "property-solutions":{title:"Property Solutions in Maryland — Buying, Selling & Investment Support",description:"Residential and commercial property solutions in Maryland: buying and selling support, investment guidance, management coordination, and homeowner solutions.",keywords:["property solutions Maryland","sell house Maryland","commercial property support"]},
 "facility-solutions":{title:"Facility Solutions & Janitorial Services in Maryland, DC & Virginia",description:"Janitorial, building, environmental, waste, supplies, and facility support services (primary NAICS 561210, plus janitorial, landscaping, waste, supplies, and building services) for government and commercial sites across Maryland, DC, Virginia, Delaware, Pennsylvania, and New Jersey.",keywords:["janitorial services Maryland","facility support services","commercial cleaning Maryland"]},
 faq:{title:"FAQ — Selling Your House As-Is, Referrals & Government Services",description:"Answers about selling your Maryland house fast for cash, as-is condition, closing timelines, $500 seller referrals, investing, and government services.",keywords:["sell house as-is FAQ","cash offer questions","how fast can I sell my house"]},
 "referral-form":{title:"Refer a Seller & Earn $500 at Closing",description:"Know someone who needs to sell a house as-is in Maryland? Refer them to iVIbeZ and earn $500 when the deal closes.",keywords:["refer a seller earn $500","seller referral Maryland"]},
 "referral-terms":{title:"Referral Terms — $500 Seller Referral at Closing",description:"Terms for the iVIbeZ $500 seller referral reward: eligibility, one reward per property, payment after closing and funding, taxes, verification, and no guarantee.",keywords:["seller referral terms","refer a seller earn $500"]},
 appointments:{title:"Book a Free Property or Service Consultation",description:"Book a consultation to sell your Maryland house, partner as a realtor or investor, or discuss facility and government requirements.",keywords:["free property consultation Maryland","sell house consultation"]},
 reviews:{title:"Reviews & Referrals — iVIbeZ Solutions",description:"Share feedback, refer a Maryland seller for $500 at closing, or start working with iVIbeZ Solutions.",keywords:["iVIbeZ reviews","refer a seller"]},
 about:{title:"About iVIbeZ Solutions — Army Reserve–Owned Maryland Company",description:"Army Reserve–owned iVIbeZ Solutions LLC provides property, facility, professional, technology, and government contracting services from Maryland across six states.",keywords:["Army Reserve owned business Maryland","iVIbeZ Solutions"]},
 "contact-us-gov":{title:"Government Contracting Inquiries — UEI FBS8CKY5EDS5, CAGE 19VS8",description:"Contracting inquiries, capability statement, and NAICS alignment for SAM.gov-registered iVIbeZ Solutions LLC.",keywords:["government contracting inquiries","capability statement","UEI FBS8CKY5EDS5"]},
};

export function pageMetadata(slug: string): Metadata {
  const p = PAGES[slug]; const s = SEO[slug];
  // Legacy duplicate folders (contact-us/gov-home/facility-services) redirect in
  // next.config.ts; if one still exists locally, don't crash the build on it.
  if (!p && !s) return seoMetadata({ title: "iVIbeZ Solutions LLC", description: "Property, facility, professional, and government contracting services in Maryland, DC, and Virginia.", path: `/${slug}`, keywords: ["iVIbeZ Solutions"] });
  if (s) return seoMetadata({ ...s, path: `/${slug}` });
  const isNaics = slug.startsWith("naics-");
  return seoMetadata({ title: isNaics ? `${p.title} Services in Maryland, DC & Virginia` : p.title,
    description: `${p.intro} SAM.gov registered iVIbeZ Solutions LLC — Maryland, DC, Virginia, Delaware, Pennsylvania, and New Jersey.`,
    path: `/${slug}`, keywords: [p.title, "iVIbeZ Solutions", "Maryland", "government contracting"] });
}
const RELATED: [string,string][] = [["/seller","Sell Your House Fast in Maryland"],["/seller-lead-sheet","Get a Free Cash Offer"],["/property-solutions","Property Solutions"],["/facility-solutions","Facility & Janitorial Services"],["/government-contracting","Government Contracting"],["/request-service","Request a Service"]];

/** Shared layout for the data-driven public pages (pages-data.ts).
 *  `afterHero` renders inside the shell (above the body/form, below the
 *  hero) — e.g. the seller page's property-evaluation CTA. */
export default function PublicPage({
  data,
  afterHero,
}: {
  data: PublicPageData;
  afterHero?: ReactNode;
}) {
  if (!data) return (<PublicShell><section className="page-hero"><div className="container"><h1>This page has moved.</h1><p className="lead">Please use the navigation above, or contact Contact@ivibezsolutions.com.</p></div></section></PublicShell>);
  return (
    <PublicShell>
      <JsonLd data={breadcrumbJsonLd(data.title, `/${data.slug}`)} />
      <JsonLd data={serviceJsonLd(data.title, data.intro, `/${data.slug}`)} />
      {(data.slug==="seller"||data.slug==="faq") && <JsonLd data={faqJsonLd(SELLER_FAQS)} />}
      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">{data.eyebrow}</div>
          <h1>{data.heading}</h1>
          <p className="lead">{data.intro}</p>
          {data.cta && (
            <div className="hero-buttons">
              {data.cta.href.endsWith(".pdf") ? (
                <a href={data.cta.href} className="btn btn-primary">
                  {data.cta.label}
                </a>
              ) : (
                <Link href={data.cta.href} className="btn btn-primary">
                  {data.cta.label}
                </Link>
              )}
            </div>
          )}
        </div>
      </section>

      {afterHero}


      {(() => {
        const legal = data.slug === "terms-of-use" || data.slug === "privacy" || data.slug === "referral-terms";
        const ex = legal ? undefined : PAGE_EXTRAS[data.slug] ?? (data.slug.startsWith("naics-") ? naicsExtras(data.eyebrow.replace("NAICS ", ""), data.sections[0]?.bullets ?? []) : undefined);
        if (!ex) return null;
        return (
          <>
            {ex.image && (
              <section className="section rich-intro"><div className="container rich-split">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="rich-img" src={ex.image.src} alt={ex.image.alt} width={1200} height={900} loading="lazy" decoding="async" />
                <div>
                  <div className="section-label">{ex.cardsLabel ?? data.eyebrow}</div>
                  <h2 className="section-title">{ex.cardsTitle}</h2>
                  {ex.cardsIntro && <p className="section-subtitle">{ex.cardsIntro}</p>}
                  <p className="section-subtitle">{data.intro}</p>
                </div>
              </div></section>
            )}
            {ex.cards && (
              <section className="section section-services"><div className="container">
                {!ex.image && (<div className="section-head"><div className="section-label">{ex.cardsLabel}</div><h2 className="section-title">{ex.cardsTitle}</h2>{ex.cardsIntro && <p className="section-subtitle">{ex.cardsIntro}</p>}</div>)}
                <div className="pillars">
                  {ex.cards.map((c, i) => (
                    <article key={c.title} className={`pillar${i % 2 ? " pillar-green" : ""}`}>
                      <h3>{c.title}</h3>
                      {c.subtitle && <p className="pillar-subtitle">{c.subtitle}</p>}
                      <p className="prop-card-body">{c.body}</p>
                      {c.bullets && <ul>{c.bullets.map((b) => <li key={b}>{b}</li>)}</ul>}
                      {c.href && (c.href.endsWith(".pdf")
                        ? <a className="btn pillar-btn" href={c.href}>{c.linkLabel ?? "Learn More"} →</a>
                        : <Link className="btn pillar-btn" href={c.href}>{c.linkLabel ?? "Learn More"} →</Link>)}
                    </article>
                  ))}
                </div>
              </div></section>
            )}
            {ex.process && (
              <section className="section"><div className="container">
                <div className="section-head"><div className="section-label">How It Works</div><h2 className="section-title">{ex.processTitle}</h2></div>
                <div className="process-grid">
                  {ex.process.map((st, i) => (
                    <div key={st.title} className="process-step rich-step">
                      <div className="process-number">{String(i + 1).padStart(2, "0")}</div>
                      <h3 className="process-step-title">{st.title}</h3>
                      <p className="process-step-body">{st.body}</p>
                    </div>
                  ))}
                </div>
              </div></section>
            )}
            {ex.chips && (
              <section className="section section-soft rich-chips"><div className="container">
                <div className="section-head" style={{ margin: "0 auto 40px", textAlign: "center" }}>
                  <div className="section-label" style={{ justifyContent: "center" }}>{ex.chipsLabel}</div>
                  <h2 className="section-title">{ex.chipsTitle}</h2>
                  {ex.chipsIntro && <p className="section-subtitle" style={{ margin: "0 auto" }}>{ex.chipsIntro}</p>}
                </div>
                <div className="chip-grid">{ex.chips.map((c) => <span key={c} className="chip">{c}</span>)}</div>
              </div></section>
            )}
          </>
        );
      })()}

      <section className="page-body">
        <div
          className={`container grid items-start gap-14 ${
            data.form ? "lg:grid-cols-[1.25fr_0.75fr]" : ""
          }`}
        >
          <div>
            {data.sections.map((s) => (
              <div key={s.heading} className="prose-block">
                <h2>{s.heading}</h2>
                {s.body && <p>{s.body}</p>}
                {s.bullets && (
                  <ul className="rule-list">
                    {s.bullets.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
          {data.form && (
            <LeadForm subject={data.form.subject} fields={data.form.fields} />
          )}
        </div>
      </section>
      <nav aria-label="Related services" className="section section-soft"><div className="container">
        <h2 className="section-title">Explore related services</h2>
        <ul className="rule-list">{RELATED.filter(([h])=>h!==`/${data.slug}`).map(([h,l])=><li key={h}><Link href={h}>{l}</Link></li>)}</ul>
      </div></nav>
    </PublicShell>
  );
}
