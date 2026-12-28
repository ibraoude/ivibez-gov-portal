import type { Metadata } from "next";
import Link from "next/link";
import PublicShell, {
  btnPrimary,
  eyebrow,
  heroSection,
  sectionHeading,
  wrap,
} from "../components/public/PublicShell";
import ServiceCards from "../components/public/ServiceCards";
import { CheckList } from "../components/public/CompanyPanel";
import { FOOTPRINT_LONG } from "../components/public/content";

const DESCRIPTION =
  "Janitorial (561720), facility support (561210/561790), paper supplies (424130), secure data destruction, waste collection support (562111), and professional & data services.";

export const metadata: Metadata = {
  title: "Services",
  description: DESCRIPTION,
  alternates: { canonical: "/services" },
  openGraph: { title: "Services | iVIbeZ Solutions LLC", description: DESCRIPTION, url: "/services" },
};

export default function ServicesPage() {
  return (
    <PublicShell>
      <section className={`${heroSection} pb-11 pt-14`}>
        <div className={wrap}>
          <div className={eyebrow}>Services</div>
          <h1 className="mb-4 mt-3 max-w-3xl text-4xl font-bold leading-[1.12] sm:text-5xl">
            Services built around your facility.
          </h1>
          <p className="max-w-3xl text-lg text-[#d6e6f2]">
            Janitorial, facility support, supplies, secure destruction, and
            professional services — delivered as prime with subcontractor
            partners, managed end to end by iVIbeZ.
          </p>
        </div>
      </section>

      <section className="py-14">
        <div className={wrap}>
          <ServiceCards />

          <div className="mt-9 grid items-start gap-9 lg:grid-cols-[1.2fr_0.8fr]">
            <div>
              <h2 className={sectionHeading}>How delivery works</h2>
              <CheckList
                items={[
                  <>
                    <strong>Scope &amp; schedule:</strong> we confirm
                    requirements, frequency, and site rules up front.
                  </>,
                  <>
                    <strong>Staffed delivery:</strong> qualified subcontractor
                    partners perform on-site work.
                  </>,
                  <>
                    <strong>Quality assurance:</strong> iVIbeZ oversees
                    scheduling, inspections, and issue resolution.
                  </>,
                  <>
                    <strong>Reporting:</strong> clear updates and documentation
                    for your records.
                  </>,
                ]}
              />
            </div>

            <aside className="rounded-[14px] bg-[#123A8F] p-7 text-white">
              <h3 className="mb-3 text-lg font-bold">Service footprint</h3>
              <p>{FOOTPRINT_LONG}</p>
              <p className="mb-5 mt-2 text-[#c9dcee]">Based in Glen Burnie, MD.</p>
              <Link href="/contact" className={btnPrimary}>
                Discuss your requirement
              </Link>
            </aside>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}
