"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";

const GOV_ENTITIES = ["Federal agency","State","County","City / Municipality","School district","Public authority / utility","Military installation","Other"];
const SERVICES = ["Professional Services","Property & Real Estate Services","Facility Solutions / Janitorial","Government Contracting","Technology / IT Services","Secure Data Destruction","Paper & Facility Supplies","Environmental / Waste Support","Construction & Renovation Support","Other / Not sure"];
const TIMELINES = ["As soon as possible","Within 2 weeks","Within 1–3 months","Planning / quote only"];
const STEPS = ["Engagement","Scope","Contact","Review"];
const TYPES = [
  ["commercial","Commercial company","A business, property manager, or organization requesting services."],
  ["individual","Individual","A homeowner or individual requesting help directly."],
  ["government","Government / agency","A federal, state, or local public entity or installation."],
] as const;
type RequesterType = typeof TYPES[number][0];
type Fields = {
  requester_type: RequesterType; company: string; gov_entity_type: string;
  gov_entity_name: string; solicitation_number: string; service: string;
  description: string; location: string; timeline: string;
  name: string; email: string; phone: string; preferred_contact: string; hp: string;
};
const INITIAL: Fields = {
  requester_type: "commercial", company: "", gov_entity_type: "", gov_entity_name: "",
  solicitation_number: "", service: "", description: "", location: "",
  timeline: TIMELINES[0], name: "", email: "", phone: "",
  preferred_contact: "Email", hp: "",
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function RequestServiceForm() {
  const [step, setStep] = useState(0);
  const [f, setF] = useState<Fields>(INITIAL);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get("service");
    if (s && SERVICES.includes(s)) setF((v) => ({ ...v, service: s }));
  }, []);
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, [step]);

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setF((v) => ({ ...v, [k]: e.target.value }));
    setErrors((v) => ({ ...v, [k]: "" }));
  };

  function validateStep(n: number): boolean {
    const e: Record<string, string> = {};
    if (n === 0) {
      if (!f.service) e.service = "Select the service you need.";
      if (f.requester_type === "commercial" && !f.company.trim()) e.company = "Enter your company or organization.";
      if (f.requester_type === "government") {
        if (!f.gov_entity_type) e.gov_entity_type = "Select the type of government entity.";
        if (!f.gov_entity_name.trim()) e.gov_entity_name = "Enter the agency or entity name.";
      }
    }
    if (n === 1 && f.description.trim().length < 10)
      e.description = "Tell us a little more — scope, site, frequency, or deadline (at least 10 characters).";
    if (n === 2) {
      if (!f.name.trim()) e.name = "Enter your full name.";
      if (!EMAIL_RE.test(f.email.trim()))
        e.email = "Enter a valid email address, for example name@company.com.";
      if (f.preferred_contact === "Phone" && !f.phone.trim())
        e.phone = "Enter a phone number, or choose email as your preferred contact.";
    }
    if (n === 3 && !consent) e.consent = "Please confirm we may contact you about this request.";
    setErrors(e);
    return Object.keys(e).length === 0;
  }
  const next = () => { if (validateStep(step)) setStep((s) => Math.min(3, s + 1)); };
  const back = () => setStep((s) => Math.max(0, s - 1));
  const edit = (n: number) => setStep(n);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!validateStep(3)) return;
    setBusy(true); setError("");
    try {
      const body = { ...f, email: f.email.trim(), consent: "on",
        recaptchaToken: await getRecaptchaTokenOrEmpty("service_request") };
      const r = await fetch("/api/service-request", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Could not submit. Please call 302-468-7119.");
      setDone(d.tracking_id || "received");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit.");
    } finally { setBusy(false); }
  }

  if (done) return (
    <div role="status" className="rs-success">
      <p className="rs-step-kicker">Request submitted</p>
      <h2>Thank you — we have your request.</h2>
      <span className="rs-tracking">Tracking reference: {done}</span>
      <p>We emailed a confirmation to <strong>{f.email.trim()}</strong> with a secure link to track or update your request, and notified our team. We will review the scope and reply with next steps and, where pricing applies, a written quote for your approval before any work begins.</p>
      <p>Prefer a portal? <Link href="/signup">Create a free account</Link> with the same email, or <Link href="/login">log in</Link> — your request will be waiting in your client portal.</p>
    </div>
  );

  const fieldError = (k: string) => errors[k]
    ? <p className="rs-error" id={`rs-${k}-error`}>{errors[k]}</p> : null;
  const describedBy = (k: string, hint?: string) =>
    [hint ? `rs-${k}-hint` : "", errors[k] ? `rs-${k}-error` : ""].filter(Boolean).join(" ") || undefined;
  const typeLabel = TYPES.find(([v]) => v === f.requester_type)?.[1] ?? f.requester_type;
  const orgLabel = f.requester_type === "government" ? f.gov_entity_name : f.company;

  return (
    <form className="rs-card" onSubmit={submit} noValidate aria-label="Request a service">
      <ol className="rs-progress" aria-label="Request progress">
        {STEPS.map((label, i) => (
          <li key={label} className={i < step ? "done" : i === step ? "current" : ""}
            aria-current={i === step ? "step" : undefined}>
            Step {i + 1}: {label}
          </li>
        ))}
      </ol>
      {error && <p role="alert" className="rs-alert">{error}</p>}

      {step === 0 && <>
        <p className="rs-step-kicker">Step 1 of 4 — Engagement</p>
        <h2 ref={headingRef} tabIndex={-1}>Who is this request for?</h2>
        <p className="rs-sub">Choose the engagement type and service line. This routes your request to the right team.</p>
        <fieldset className="rs-fieldset">
          <legend className="rs-legend">I am requesting as <span className="rs-req" aria-hidden>*</span></legend>
          <div className="rs-choice-grid">
            {TYPES.map(([v, label, desc]) => (
              <label key={v} className={`rs-choice${f.requester_type === v ? " selected" : ""}`}>
                <input type="radio" name="requester_type" value={v}
                  checked={f.requester_type === v}
                  onChange={() => setF((s) => ({ ...s, requester_type: v }))} />
                <strong>{label}</strong><span>{desc}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="rs-grid">
          {f.requester_type === "commercial" && (
            <div className="rs-field">
              <label htmlFor="rs-company">Company / organization <span className="rs-req" aria-hidden>*</span></label>
              <input id="rs-company" name="company" className="rs-input" autoComplete="organization"
                value={f.company} onChange={set("company")} required
                aria-invalid={!!errors.company} aria-describedby={describedBy("company")} />
              {fieldError("company")}
            </div>
          )}
          {f.requester_type === "government" && <>
            <div className="rs-field">
              <label htmlFor="rs-gov-type">Type of government entity <span className="rs-req" aria-hidden>*</span></label>
              <select id="rs-gov-type" name="gov_entity_type" className="rs-input" required
                value={f.gov_entity_type} onChange={set("gov_entity_type")}
                aria-invalid={!!errors.gov_entity_type} aria-describedby={describedBy("gov_entity_type")}>
                <option value="" disabled>Select entity type</option>
                {GOV_ENTITIES.map((g) => <option key={g}>{g}</option>)}
              </select>
              {fieldError("gov_entity_type")}
            </div>
            <div className="rs-field">
              <label htmlFor="rs-gov-name">Agency / entity name <span className="rs-req" aria-hidden>*</span></label>
              <input id="rs-gov-name" name="gov_entity_name" className="rs-input" autoComplete="organization"
                placeholder="Department, county, city, school district…"
                value={f.gov_entity_name} onChange={set("gov_entity_name")} required
                aria-invalid={!!errors.gov_entity_name} aria-describedby={describedBy("gov_entity_name")} />
              {fieldError("gov_entity_name")}
            </div>
            <div className="rs-field">
              <label htmlFor="rs-solicitation">Solicitation number <span className="rs-hint">(optional)</span></label>
              <input id="rs-solicitation" name="solicitation_number" className="rs-input"
                placeholder="RFQ / RFP / IFB number, if known"
                value={f.solicitation_number} onChange={set("solicitation_number")} />
            </div>
          </>}
          <div className="rs-field">
            <label htmlFor="rs-service">Service needed <span className="rs-req" aria-hidden>*</span></label>
            <select id="rs-service" name="service" className="rs-input" required
              value={f.service} onChange={set("service")}
              aria-invalid={!!errors.service} aria-describedby={describedBy("service")}>
              <option value="" disabled>Select a service</option>
              {SERVICES.map((s) => <option key={s}>{s}</option>)}
            </select>
            {fieldError("service")}
          </div>
        </div>
      </>}

      {step === 1 && <>
        <p className="rs-step-kicker">Step 2 of 4 — Scope</p>
        <h2 ref={headingRef} tabIndex={-1}>Tell us about the work.</h2>
        <p className="rs-sub">A clear scope lets us respond with the right approach — and an accurate written quote.</p>
        <div className="rs-grid">
          <div className="rs-field full">
            <label htmlFor="rs-description">Describe what you need <span className="rs-req" aria-hidden>*</span></label>
            <p className="rs-hint" id="rs-description-hint">Scope, site size, frequency, current challenges, and any deadline. The more specific, the better our first reply.</p>
            <textarea id="rs-description" name="description" className="rs-input" required
              value={f.description} onChange={set("description")}
              aria-invalid={!!errors.description} aria-describedby={describedBy("description", "hint")} />
            {fieldError("description")}
          </div>
          <div className="rs-field">
            <label htmlFor="rs-location">Location / service area</label>
            <input id="rs-location" name="location" className="rs-input" autoComplete="address-level2"
              placeholder="City, State" value={f.location} onChange={set("location")} />
          </div>
          <div className="rs-field">
            <label htmlFor="rs-timeline">Timeline</label>
            <select id="rs-timeline" name="timeline" className="rs-input"
              value={f.timeline} onChange={set("timeline")}>
              {TIMELINES.map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
        </div>
        <p className="rs-note"><strong>How pricing works:</strong> there is no budget question here. We review your scope first, then send a written quote with the price for your approval. Nothing is charged and no work begins until you approve it.</p>
      </>}

      {step === 2 && <>
        <p className="rs-step-kicker">Step 3 of 4 — Contact</p>
        <h2 ref={headingRef} tabIndex={-1}>Where should we reply?</h2>
        <p className="rs-sub">Your confirmation, tracking link, and quote will go to this email address.</p>
        <div className="rs-grid">
          <div className="rs-field">
            <label htmlFor="rs-name">Full name <span className="rs-req" aria-hidden>*</span></label>
            <input id="rs-name" name="name" className="rs-input" autoComplete="name"
              value={f.name} onChange={set("name")} required
              aria-invalid={!!errors.name} aria-describedby={describedBy("name")} />
            {fieldError("name")}
          </div>
          <div className="rs-field">
            <label htmlFor="rs-email">Email address <span className="rs-req" aria-hidden>*</span></label>
            <input id="rs-email" name="email" type="email" className="rs-input"
              autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              placeholder="name@company.com"
              value={f.email} onChange={set("email")} required
              aria-invalid={!!errors.email} aria-describedby={describedBy("email")} />
            {fieldError("email")}
          </div>
          <div className="rs-field">
            <label htmlFor="rs-phone">Phone <span className="rs-hint">(optional)</span></label>
            <input id="rs-phone" name="phone" type="tel" className="rs-input"
              autoComplete="tel" inputMode="tel" placeholder="(555) 555-5555"
              value={f.phone} onChange={set("phone")}
              aria-invalid={!!errors.phone} aria-describedby={describedBy("phone")} />
            {fieldError("phone")}
          </div>
          <div className="rs-field">
            <label htmlFor="rs-preferred">Preferred contact</label>
            <select id="rs-preferred" name="preferred_contact" className="rs-input"
              value={f.preferred_contact} onChange={set("preferred_contact")}>
              <option>Email</option><option>Phone</option><option>Either</option>
            </select>
          </div>
        </div>
      </>}

      {step === 3 && <>
        <p className="rs-step-kicker">Step 4 of 4 — Review</p>
        <h2 ref={headingRef} tabIndex={-1}>Review and submit.</h2>
        <p className="rs-sub">Confirm the details below. After submitting, you will receive a tracking reference and a secure link by email.</p>
        <section className="rs-review" aria-label="Engagement summary">
          <div className="rs-review-head"><h3>Engagement</h3>
            <button type="button" className="rs-edit" onClick={() => edit(0)}>Edit</button></div>
          <dl>
            <dt>Requesting as</dt><dd>{typeLabel}</dd>
            {orgLabel && <><dt>{f.requester_type === "government" ? "Agency / entity" : "Company"}</dt><dd>{orgLabel}</dd></>}
            {f.requester_type === "government" && <><dt>Entity type</dt><dd>{f.gov_entity_type}</dd></>}
            {f.solicitation_number && <><dt>Solicitation</dt><dd>{f.solicitation_number}</dd></>}
            <dt>Service</dt><dd>{f.service}</dd>
          </dl>
        </section>
        <section className="rs-review" aria-label="Scope summary">
          <div className="rs-review-head"><h3>Scope</h3>
            <button type="button" className="rs-edit" onClick={() => edit(1)}>Edit</button></div>
          <dl>
            <dt>Description</dt><dd>{f.description}</dd>
            {f.location && <><dt>Location</dt><dd>{f.location}</dd></>}
            <dt>Timeline</dt><dd>{f.timeline}</dd>
            <dt>Pricing</dt><dd>Written quote after scope review — for your approval before work begins.</dd>
          </dl>
        </section>
        <section className="rs-review" aria-label="Contact summary">
          <div className="rs-review-head"><h3>Contact</h3>
            <button type="button" className="rs-edit" onClick={() => edit(2)}>Edit</button></div>
          <dl>
            <dt>Name</dt><dd>{f.name}</dd>
            <dt>Email</dt><dd>{f.email.trim()}</dd>
            {f.phone && <><dt>Phone</dt><dd>{f.phone}</dd></>}
            <dt>Preferred contact</dt><dd>{f.preferred_contact}</dd>
          </dl>
        </section>
        <label className="rs-consent">
          <input type="checkbox" name="consent" checked={consent} required
            onChange={(e) => { setConsent(e.target.checked); setErrors((v) => ({ ...v, consent: "" })); }}
            aria-invalid={!!errors.consent} aria-describedby={describedBy("consent")} />
          <span>I agree iVIbeZ Solutions may contact me about this request by email or phone. <span className="rs-req" aria-hidden>*</span></span>
        </label>
        {fieldError("consent")}
      </>}

      <input type="text" name="hp" tabIndex={-1} autoComplete="off" className="hidden"
        aria-hidden="true" value={f.hp} onChange={set("hp")} />
      <div className="rs-actions">
        {step > 0
          ? <button type="button" className="rs-btn rs-btn-ghost" onClick={back} disabled={busy}>← Back</button>
          : <span aria-hidden="true" />}
        {step < 3
          ? <button type="button" className="rs-btn rs-btn-primary" onClick={next}>Continue →</button>
          : <button type="submit" className="rs-btn rs-btn-primary" disabled={busy}>
              {busy ? "Submitting…" : "Submit request"}
            </button>}
      </div>
      <p className="rs-account">Already have an account? <Link href="/login">Log in</Link> to track requests in the client portal. New here? <Link href="/signup">Create an account</Link> — optional, and no organization join is needed.</p>
    </form>
  );
}
