import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import PublicShell from "./PublicShell";
import LeadForm from "./LeadForm";
import { PAGES, type PublicPageData } from "./pages-data";

export function pageMetadata(slug: string): Metadata {
  const p = PAGES[slug];
  return {
    title: p.title,
    description: p.intro,
    alternates: { canonical: `/${slug}` },
    openGraph: {
      title: `${p.title} | iVIbeZ Solutions LLC`,
      description: p.intro,
      url: `/${slug}`,
    },
  };
}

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
  return (
    <PublicShell>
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
    </PublicShell>
  );
}
