import type { Metadata } from "next";
import PublicShell, {
  btnPrimary,
  eyebrow,
  heroSection,
  wrap,
} from "../components/public/PublicShell";
import ContactForm from "../components/public/ContactForm";
import CompanyPanel from "../components/public/CompanyPanel";
import {
  CAGE,
  EMAIL,
  LOCATION,
  PHONE_DISPLAY,
  PHONE_HREF,
  UEI,
} from "../components/public/content";

const DESCRIPTION =
  "Contact iVIbeZ Solutions LLC in Glen Burnie, MD. Call 302-468-7119 or email iedou@ivibezsolutions.com.";

export const metadata: Metadata = {
  title: "Contact",
  description: DESCRIPTION,
  alternates: { canonical: "/contact" },
  openGraph: {
    title: "Contact | iVIbeZ Solutions LLC",
    description: DESCRIPTION,
    url: "/contact",
  },
};

export default function ContactPage() {
  return (
    <PublicShell>
      <section className={`${heroSection} pb-11 pt-14`}>
        <div className={wrap}>
          <div className={eyebrow}>Contact</div>
          <h1 className="mb-4 mt-3 max-w-3xl text-4xl font-bold leading-[1.12] sm:text-5xl">
            Let&apos;s discuss your requirement.
          </h1>
          <p className="max-w-3xl text-lg text-[#d6e6f2]">
            Call{" "}
            <a href={PHONE_HREF} className="font-semibold text-[#7fe3ea] hover:underline">
              {PHONE_DISPLAY}
            </a>{" "}
            or email{" "}
            <a
              href={`mailto:${EMAIL}`}
              className="font-semibold text-[#7fe3ea] hover:underline"
            >
              {EMAIL}
            </a>
            . Based in Glen Burnie, MD, serving MD, DE, VA, DC, PA, and NJ.
          </p>
        </div>
      </section>

      <section className="py-14">
        <div className={`${wrap} grid items-start gap-9 lg:grid-cols-[1.2fr_0.8fr]`}>
          <ContactForm />

          <CompanyPanel
            title="Direct contact"
            rows={[
              {
                label: "Phone",
                value: (
                  <a href={PHONE_HREF} className="text-[#7fe3ea] hover:underline">
                    {PHONE_DISPLAY}
                  </a>
                ),
              },
              {
                label: "Email",
                value: (
                  <a href={`mailto:${EMAIL}`} className="text-[#7fe3ea] hover:underline">
                    {EMAIL}
                  </a>
                ),
              },
              { label: "Location", value: LOCATION },
              { label: "UEI", value: UEI },
              { label: "CAGE", value: CAGE },
            ]}
          >
            <p className="mt-5">
              <a href="/capability-statement.pdf" className={btnPrimary}>
                Capability Statement (PDF)
              </a>
            </p>
          </CompanyPanel>
        </div>
      </section>
    </PublicShell>
  );
}
