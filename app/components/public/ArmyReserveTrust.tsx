import Link from "next/link";
import { ARMY_RESERVE_DISCLAIMER } from "./content";

/**
 * Owner-background trust copy, mirroring the SONED GROUP treatment.
 *
 * Accuracy guardrails: iVIbeZ Solutions LLC's owner is a currently serving
 * U.S. Army Reserve soldier. Do not change this to "veteran-owned"
 * unless/until that status is actually true, do not name the owner here,
 * and do not add Army or Department of Defense logos, seals, or
 * endorsement language.
 */

const TRUST_POINTS = [
  {
    title: "Disciplined execution",
    text: "Defined scope, schedule, and responsibilities agreed before work begins.",
  },
  {
    title: "Clear communication",
    text: "Responsive updates from first contact through completion and close-out.",
  },
  {
    title: "Documented quality",
    text: "Quality checks and reporting built into every engagement we manage.",
  },
  {
    title: "Accountability",
    text: "One accountable partner for the contract, the schedule, and the result.",
  },
] as const;

function TrustPoints() {
  return (
    <ul className="army-trust-points">
      {TRUST_POINTS.map((point) => (
        <li key={point.title}>
          <h3>{point.title}</h3>
          <p>{point.text}</p>
        </li>
      ))}
    </ul>
  );
}

/** Compact trust strip shown directly below the homepage hero. */
export function ArmyReserveTrustStrip() {
  return (
    <section
      className="army-trust army-trust-strip"
      aria-labelledby="army-reserve-trust-heading"
    >
      <div className="container army-trust-grid">
        <div>
          <div className="section-label">Owner-Operated</div>
          <h2 id="army-reserve-trust-heading" className="section-title">
            Army Reserve–Owned. Built on Integrity.
          </h2>
          <p className="army-trust-lead">
            iVIbeZ Solutions LLC is owned and operated by a serving U.S. Army
            Reserve soldier. That service background shapes how we work:
            disciplined planning, clear communication, documented quality
            checks, and accountability on every engagement — for government,
            commercial, and private clients across Maryland, Washington DC,
            and Virginia.
          </p>
          <Link href="/about#army-reserve-owned" className="text-link">
            Read more about iVIbeZ →
          </Link>
          <p className="army-trust-disclaimer">{ARMY_RESERVE_DISCLAIMER}</p>
        </div>
        <TrustPoints />
      </div>
    </section>
  );
}

/** Fuller owner-background section for the About page; no owner name. */
export function ArmyReserveTrustSection() {
  return (
    <section
      id="army-reserve-owned"
      className="army-trust army-trust-about"
      aria-labelledby="army-reserve-owned-heading"
    >
      <div className="container army-trust-grid">
        <div>
          <div className="section-label on-dark">
            Service, Applied to Every Engagement
          </div>
          <h2 id="army-reserve-owned-heading" className="section-title-white">
            Army Reserve–Owned. Built on Integrity.
          </h2>
          <p className="army-trust-lead">
            iVIbeZ Solutions LLC is owned and operated by a serving U.S. Army
            Reserve soldier. The standard is straightforward: show up
            prepared, communicate clearly, document the work, and finish
            what we start.
          </p>
          <p className="army-trust-lead">
            That is the operating culture behind iVIbeZ — clear scopes,
            dependable scheduling, quality assurance, and accountability
            from the first conversation through completion, serving clients
            in Maryland, Washington DC, and Virginia and across our wider
            footprint.
          </p>
          <p className="army-trust-disclaimer">{ARMY_RESERVE_DISCLAIMER}</p>
        </div>
        <TrustPoints />
      </div>
    </section>
  );
}
