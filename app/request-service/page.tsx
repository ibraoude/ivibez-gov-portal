import type { Metadata } from "next";
import Link from "next/link";
import PublicShell from "@/app/components/public/PublicShell";
import RequestServiceForm from "./RequestServiceForm";
import "./request-service.css";

export const metadata: Metadata = {
  title: "Request a Service",
  description: "Start a service request with iVIbeZ Solutions — commercial, government, or individual. Scope review first, then a written quote for your approval.",
};

export default function Page() {
  return (
    <PublicShell>
      <section className="rs-hero">
        <div className="container rs-hero-grid">
          <div>
            <p className="rs-eyebrow">Request a Service</p>
            <h1>Start with the scope. We will handle the rest.</h1>
            <p className="rs-lede">
              Tell us what you need in four short steps. Our team reviews every
              request, confirms the approach, and sends a written quote for
              your approval before any work begins.
            </p>
          </div>
          <div className="rs-hero-card" aria-label="What happens next">
            <h2>What happens next</h2>
            <ol>
              <li><b>1</b><span>You submit the scope and receive a tracking reference by email.</span></li>
              <li><b>2</b><span>We review fit, location, and timeline — and ask questions if needed.</span></li>
              <li><b>3</b><span>You receive a written quote. Approve it only when you are ready.</span></li>
            </ol>
          </div>
        </div>
      </section>

      <section className="rs-wrap">
        <RequestServiceForm />
        <aside className="rs-aside" aria-label="Request guidance">
          <div className="rs-aside-card">
            <h2>How pricing is set</h2>
            <p>
              We do not ask for a budget up front. Price depends on scope,
              site, frequency, and timeline — so we review your request first,
              then quote in writing. You approve the price before work starts.
            </p>
          </div>
          <div className="rs-aside-card">
            <h2>Who we serve</h2>
            <ul>
              <li>Commercial companies and property teams</li>
              <li>Federal, state, and local government</li>
              <li>Individuals and homeowners</li>
            </ul>
            <p>SAM.gov-registered. Serving MD, DC, VA, DE, PA, and NJ.</p>
          </div>
          <div className="rs-aside-card navy">
            <h2>Prefer to talk first?</h2>
            <p>
              Call <a href="tel:+13024687119">302-468-7119</a> or email{" "}
              <a href="mailto:Contact@ivibezsolutions.com">Contact@ivibezsolutions.com</a>.
            </p>
            <p>
              Already a client? <Link href="/login?returnTo=/client">Open the client portal</Link>.
            </p>
          </div>
        </aside>
      </section>
    </PublicShell>
  );
}
