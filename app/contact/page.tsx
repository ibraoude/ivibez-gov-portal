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
  "Contact Army Reserve–owned iVIbeZ Solutions LLC in Maryland. Call 302-468-7119 or email Contact@ivibezsolutions.com.";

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
      <section className={heroSection}>
        <div className={wrap}>
          <div className={eyebrow}>Contact</div>
          <h1 >
            Let&apos;s discuss your requirement.
          </h1>
          <p className="lead">
            Call{" "}
            <a href={PHONE_HREF} className="font-semibold text-white underline decoration-[#16A34A] decoration-2 underline-offset-4 hover:text-[#7ee2a8]">
              {PHONE_DISPLAY}
            </a>{" "}
            or email{" "}
            <a
              href={`mailto:${EMAIL}`}
              className="font-semibold text-white underline decoration-[#16A34A] decoration-2 underline-offset-4 hover:text-[#7ee2a8]"
            >
              {EMAIL}
            </a>
            . Based in Maryland, serving MD, DE, VA, DC, PA, and NJ.
          </p>
        </div>
      </section>

      <section className="page-body">
        <div className={`${wrap} grid items-start gap-9 lg:grid-cols-[1.2fr_0.8fr]`}>
          <ContactForm />

          <CompanyPanel
            title="Direct contact"
            rows={[
              {
                label: "Phone",
                value: (
                  <a href={PHONE_HREF} className="text-white underline decoration-[#16A34A] decoration-2 underline-offset-4 hover:text-[#7ee2a8]">
                    {PHONE_DISPLAY}
                  </a>
                ),
              },
              {
                label: "Email",
                value: (
                  <a href={`mailto:${EMAIL}`} className="text-white underline decoration-[#16A34A] decoration-2 underline-offset-4 hover:text-[#7ee2a8]">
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
