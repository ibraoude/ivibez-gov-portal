import { SERVICES } from "./content";

/** NAICS service list — thin rules, no cards or icon tiles. */
export default function ServiceCards() {
  return (
    <div className="svc-cards">
      {SERVICES.map((service) => (
        <article key={service.title} className="svc-card">
          <div className="kicker">{service.naics}</div>
          <h3>{service.title}</h3>
          <p>{service.description}</p>
        </article>
      ))}
    </div>
  );
}
