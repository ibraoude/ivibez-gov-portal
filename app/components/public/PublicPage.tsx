import type { Metadata } from "next";
import Link from "next/link";
import PublicShell, { btnPrimary, eyebrow, heroSection, sectionHeading, wrap } from "./PublicShell";
import LeadForm from "./LeadForm";
import { PAGES, type PublicPageData } from "./pages-data";

export function pageMetadata(slug: string): Metadata {
  const p = PAGES[slug];
  return {
    title: p.title,
    description: p.intro,
    alternates: { canonical: `/${slug}` },
    openGraph: { title: `${p.title} | iVIbeZ Solutions LLC`, description: p.intro, url: `/${slug}` },
  };
}

export default function PublicPage({ data }: { data: PublicPageData }) {
  return (
    <PublicShell>
      <section className={`${heroSection} pb-11 pt-14`}>
        <div className={wrap}>
          <div className={eyebrow}>{data.eyebrow}</div>
          <h1 className="mb-4 mt-3 max-w-3xl text-4xl font-bold leading-[1.12] sm:text-5xl">{data.heading}</h1>
          <p className="max-w-3xl text-lg text-[#d6e6f2]">{data.intro}</p>
          {data.cta && <p className="mt-7"><Link href={data.cta.href} className={btnPrimary}>{data.cta.label}</Link></p>}
        </div>
      </section>
      <section className="py-14">
        <div className={`${wrap} grid items-start gap-9 ${data.form ? "lg:grid-cols-[1.2fr_0.8fr]" : ""}`}>
          <div className="space-y-10">
            {data.sections.map((s) => (
              <div key={s.heading}>
                <h2 className={sectionHeading}>{s.heading}</h2>
                {s.body && <p className="mt-3 max-w-3xl leading-relaxed text-[#40536a] dark:text-gray-300">{s.body}</p>}
                {s.bullets && (
                  <ul className="mt-3 space-y-2">
                    {s.bullets.map((b) => (
                      <li key={b} className="flex gap-2.5 text-[#40536a] dark:text-gray-300">
                        <span aria-hidden className="mt-1 font-bold text-[#2E7D32]">✓</span><span>{b}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
          {data.form && <LeadForm subject={data.form.subject} fields={data.form.fields} />}
        </div>
      </section>
    </PublicShell>
  );
}
