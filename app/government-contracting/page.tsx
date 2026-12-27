import type { Metadata } from "next";
import Link from "next/link";
import PublicShell, {
  btnGhost,
  btnPrimary,
  eyebrow,
  heroSection,
  sectionHeading,
  sectionSub,
  wrap,
} from "../components/public/PublicShell";
import CompanyPanel, {
  CheckList,
  registrationRows,
} from "../components/public/CompanyPanel";
import {
  EMAIL,
  NAICS_CODES,
  ORGANIZATION_JSON_LD,
} from "../components/public/content";

const DESCRIPTION =
  "SAM.gov registered prime contractor. UEI FBS8CKY5EDS5, CAGE 19VS8. NAICS 561210, 561720, 424130, 561790, 561990, 562111. Download our capability statement.";

export const metadata: Metadata = {
  title: "Government Contracting",
  description: DESCRIPTION,
  alternates: { canonical: "/government-contracting" },
  openGraph: {
    title: "Government Contracting | iVIbeZ Solutions LLC",
    description: DESCRIPTION,
    url: "/government-contracting",
  },
};

export default function GovernmentContractingPage() {
  return (
    <PublicShell>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(ORGANIZATION_JSON_LD),
        }}
      />

      <section className={`${heroSection} pb-11 pt-14`}>
        <div className={wrap}>
          <div className={eyebrow}>Government Contracting</div>
          <h1 className="mb-4 mt-3 max-w-3xl text-4xl font-bold leading-[1.12] sm:text-5xl">
            Ready to support your mission.
          </h1>
          <p className="max-w-3xl text-lg text-[#d6e6f2]">
            iVIbeZ Solutions LLC is registered in SAM.gov and pursues federal,
            state, and local requirements across the Mid-Atlantic as prime
            contractor with subcontractor partners.
          </p>
          <div className="mt-7 flex flex-wrap gap-3.5">
            <a href="/capability-statement.pdf" className={btnPrimary}>
              Download Capability Statement (PDF)
            </a>
            <Link href="/contact" className={btnGhost}>
              Contact Us
            </Link>
          </div>
        </div>
      </section>

      <section className="py-14">
        <div className={`${wrap} grid items-start gap-9 lg:grid-cols-[1.2fr_0.8fr]`}>
          <div>
            <h2 className={sectionHeading}>Core competencies</h2>
            <CheckList
              items={[
                "Janitorial and custodial services for government facilities",
                "Facility support and operations assistance",
                "Paper and janitorial supply delivery",
                "Secure data destruction coordination",
                "Waste collection support",
                "Professional, financial management, and data services",
              ]}
            />

            <h2 className={`${sectionHeading} mt-9`}>Differentiators</h2>
            <CheckList
              items={[
                "Prime-contractor accountability: contract management, scheduling, QA, and reporting handled by iVIbeZ",
                "OSHA 30–trained leadership",
                "Responsive, direct communication with decision-makers",
                "Mid-Atlantic footprint: MD, DE, VA, DC, PA, and NJ",
              ]}
            />
          </div>

          <CompanyPanel title="Registration data" rows={registrationRows} />
        </div>
      </section>

      <section className="pb-14">
        <div className={wrap}>
          <h2 className={sectionHeading}>NAICS codes</h2>
          <p className={sectionSub}>
            Primary and additional codes under which iVIbeZ pursues work.
          </p>

          <div className="mt-6 overflow-x-auto rounded-[14px] border border-[#dbe5ec] dark:border-white/10">
            <table className="w-full border-collapse bg-white dark:bg-white/5">
              <thead>
                <tr className="bg-[#0a2342] text-left text-white">
                  <th className="px-4 py-3.5 font-bold">NAICS</th>
                  <th className="px-4 py-3.5 font-bold">Description</th>
                </tr>
              </thead>
              <tbody>
                {NAICS_CODES.map((row) => (
                  <tr
                    key={row.code}
                    className="border-t border-[#dbe5ec] dark:border-white/10"
                  >
                    <td className="px-4 py-3.5 font-semibold">{row.code}</td>
                    <td className="px-4 py-3.5">{row.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="mt-4 text-sm text-[#5b6b7a] dark:text-gray-400">
            For our full capability statement,{" "}
            <a
              href="/capability-statement.pdf"
              className="font-semibold text-[#0e7c86] hover:underline dark:text-[#7fe3ea]"
            >
              download the PDF
            </a>{" "}
            or email{" "}
            <a
              href={`mailto:${EMAIL}`}
              className="font-semibold text-[#0e7c86] hover:underline dark:text-[#7fe3ea]"
            >
              {EMAIL}
            </a>
            .
          </p>
        </div>
      </section>
    </PublicShell>
  );
}
