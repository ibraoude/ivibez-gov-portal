"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";

const STORAGE_KEY = "ivibez_seller_lead_draft_v3";
type RepeatKey = "additions" | "defects" | "upgrades" | "owedItems";
type FormState = { [key: string]: any; conditionFlags: string[]; dealNotes: string } & Record<RepeatKey, string[]>;

const EMPTY: FormState = {
  date: "", leadSource: "", workPhone: "", firstName: "", lastName: "", cellPhone: "", email: "",
  ownersOnTitle: "", mortgageHolder: "", propertyAddress: "", propertyAddress2: "", city: "", state: "", zip: "",
  beds: "", baths: "", sqftAuto: "", yearBuiltAuto: "", estimatedValue: "", style: "", yearBuilt: "",
  propertySqft: "", lotSqft: "", bedrooms: "", bathrooms: "", garage: "", driveway: "",
  structural: "", mechanical: "", foundation: "", mortgagePayment: "", taxAmount: "", insuranceAmount: "",
  anyLien: "", currentOnPayments: "", monthsBehindMortgage: "", amountBehindMortgage: "", monthsBackTax: "",
  amountBackTaxes: "", mortgageCompany1: "", mortgageCompany2: "", interestRate1: "", interestRate2: "",
  fixedAdjustable1: "", fixedAdjustable2: "", motivation: "", sellTimeline: "", askingPrice: "",
  amountReasoning: "", priceNegotiable: "", quickCloseNegotiable: "", ownershipStructure: "",
  decisionReady: "", cantSellPlan: "", conditionFlags: [], dealNotes: "",
  additions: [""], defects: [""], upgrades: [""], owedItems: [""],
};
const STEPS = [
  { name: "Seller", title: "Seller Information", sub: "Your contact details and how you found us. We use this only to follow up about your property." },
  { name: "Property", title: "Property Information", sub: "The property address and its key features. Use Lookup to pre-fill public records where available." },
  { name: "Condition", title: "Property Condition", sub: "An honest picture of condition helps us price fairly — no repairs or cleanup needed before you talk to us." },
  { name: "Mortgage", title: "Mortgage & Liens", sub: "Approximate figures are fine. This helps us structure an offer that works with what is owed." },
  { name: "Motivation", title: "Price & Timeline", sub: "Your goals and timing, so we can tailor an offer and closing schedule to your situation." },
];
const FLAGS = ["Roof Damage", "Plumbing Issues", "Electrical Issues", "Foundation Issues", "Water Damage", "Cosmetic Repairs"];

const money = (s: string) => { const n = Number(String(s || "").replace(/[^\d.]/g, "")); return Number.isFinite(n) ? n : 0; };
const fmt = (n: number) => n ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n) : "$0";
const fmtPhone = (v: string) => { const x = v.replace(/\D/g, "").slice(0, 10); if (x.length > 6) return `(${x.slice(0, 3)}) ${x.slice(3, 6)}-${x.slice(6)}`; if (x.length > 3) return `(${x.slice(0, 3)}) ${x.slice(3)}`; return x ? `(${x}` : ""; };

function scoreLead(d: FormState) {
  let score = 20;
  const motivation = d.motivation.toLowerCase(), timeline = d.sellTimeline.toLowerCase();
  if (motivation) score += 10;
  if (/divorce|job|inherit|probate|foreclos|vacant|relocat|repairs|tired landlord/.test(motivation)) score += 18;
  if (/asap|30 days/.test(timeline)) score += 18; else if (/1–3 months|1-3 months/.test(timeline)) score += 10;
  if (d.priceNegotiable === "Yes") score += 12;
  if (d.quickCloseNegotiable === "Yes") score += 12;
  if (d.decisionReady === "Yes") score += 10;
  if (money(d.amountBehindMortgage) + money(d.amountBackTaxes) > 0) score += 8;
  if (d.conditionFlags.length >= 2) score += 8;
  const asking = money(d.askingPrice);
  if (asking > 0 && asking < 250000) score += 4;
  return Math.max(0, Math.min(100, score));
}

declare global { interface Window { google?: any; } }

export default function SellerLeadForm() {
  const [d, setD] = useState<FormState>(EMPTY);
  const [step, setStep] = useState(0);
  const [toast, setToast] = useState("");
  const [savedAt, setSavedAt] = useState("");
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState("");
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  // IV-11: focus the step heading on step change (not first load).
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    stepHeadingRef.current?.focus();
  }, [step]);
  const scrollBehavior = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" as const : "smooth" as const;
  const [success, setSuccess] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [lookupState, setLookupState] = useState<"idle" | "loading" | "done">("idle");
  const addressRef = useRef<HTMLInputElement>(null);
  const loaded = useRef(false);

  const showToast = (t: string) => { setToast(t); setTimeout(() => setToast(""), 5000); };
  const set = useCallback((k: string, v: string) => setD(prev => ({ ...prev, [k]: v })), []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) { setD({ ...EMPTY, ...JSON.parse(raw) }); setSavedAt("Draft restored from this device"); }
    } catch { /* ignore */ }
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(d)); setSavedAt(`Draft saved on this device · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`); } catch { /* ignore */ }
    }, 600);
    return () => clearTimeout(t);
  }, [d]);

  // Google Places autocomplete — only if a public key is configured.
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    if (!key) return;
    const init = () => {
      if (!window.google?.maps?.places || !addressRef.current) return;
      const ac = new window.google.maps.places.Autocomplete(addressRef.current, { types: ["address"], componentRestrictions: { country: "us" } });
      ac.addListener("place_changed", () => {
        const place = ac.getPlace();
        if (!place?.address_components) return;
        let city = "", state = "", zip = "", street = "";
        for (const c of place.address_components) {
          if (c.types.includes("street_number")) street = c.long_name;
          if (c.types.includes("route")) street = `${street} ${c.long_name}`.trim();
          if (c.types.includes("locality")) city = c.long_name;
          if (c.types.includes("administrative_area_level_1")) state = c.short_name;
          if (c.types.includes("postal_code")) zip = c.long_name;
        }
        setD(prev => ({ ...prev, propertyAddress: street || prev.propertyAddress, city, state, zip }));
      });
    };
    if (window.google?.maps?.places) { init(); return; }
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&libraries=places`;
    s.async = true; s.onload = init;
    document.head.appendChild(s);
  }, [step]);

  const score = useMemo(() => scoreLead(d), [d]);
  const asking = money(d.askingPrice);
  const arv = money(d.estimatedValue) || (asking ? asking * 1.15 : (Number(d.propertySqft) ? Number(d.propertySqft) * 120 : Number(d.bedrooms) ? Number(d.bedrooms) * 70000 : 0));
  const repairs = (d.structural ? 15000 : 0) + (d.mechanical ? 10000 : 0) + (d.foundation ? 20000 : 0);
  const offer = arv ? Math.max(arv * 0.7 - repairs, 0) : 0;
  const profit = arv && offer ? Math.max(arv - offer - repairs, 0) : 0;
  const checks: [string, boolean][] = [
    ["Seller contact captured", !!(d.firstName && d.cellPhone && d.email)],
    ["Property details captured", !!(d.propertyAddress && d.city && d.state)],
    ["Condition reviewed", !!(d.structural || d.mechanical || d.conditionFlags.length)],
    ["Mortgage information added", !!(d.mortgagePayment || d.mortgageCompany1 || d.amountBehindMortgage)],
    ["Motivation assessed", !!(d.motivation || d.sellTimeline || d.askingPrice)],
  ];

  const validateStep = (s: number): [string, string] => {
    if (s === 0) {
      if (!d.firstName.trim()) return ["Please enter your first name.", "firstName"];
      if (!d.lastName.trim()) return ["Please enter your last name.", "lastName"];
      if (!d.cellPhone.trim()) return ["Please enter a cell phone number so we can reach you.", "cellPhone"];
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return ["Please enter a valid email address.", "email"];
    }
    if (s === 1 && !d.propertyAddress.trim()) return ["Please enter the property address.", "propertyAddress"];
    if (s === 4 && !d.motivation.trim()) return ["Please tell us briefly what is prompting the sale.", "motivation"];
    return ["", ""];
  };
  const failValidation = (msg: string, fieldKey: string) => {
    setError(msg); setErrorField(fieldKey);
    requestAnimationFrame(() => document.getElementById(`sl-${fieldKey}`)?.focus());
  };
  const next = () => {
    const [e, f] = validateStep(step);
    if (e) { failValidation(e, f); return; }
    setError(""); setErrorField(""); setStep(Math.min(step + 1, 4));
  };

  const lookup = async () => {
    if (!d.propertyAddress || !d.city || !d.state) { failValidation("Enter the street address, city, and state first, then run Lookup.", !d.propertyAddress ? "propertyAddress" : !d.city ? "city" : "state"); return; }
    setError(""); setLookupState("loading");
    try {
      const recaptchaToken = await getRecaptchaTokenOrEmpty("property_lookup");
      const res = await fetch("/api/property-lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ property_address: d.propertyAddress, city: d.city, state: d.state, zip: d.zip, recaptchaToken }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.property) { setError("We could not find public records for that address. You can continue and enter the details manually."); setLookupState("idle"); return; }
      const p = data.property;
      setD(prev => ({ ...prev, beds: String(p.bedrooms ?? ""), baths: String(p.bathrooms ?? ""), sqftAuto: String(p.squareFootage ?? ""), yearBuiltAuto: String(p.yearBuilt ?? ""), estimatedValue: p.value ? String(p.value) : prev.estimatedValue, bedrooms: prev.bedrooms || String(p.bedrooms ?? ""), bathrooms: prev.bathrooms || String(p.bathrooms ?? ""), propertySqft: prev.propertySqft || String(p.squareFootage ?? ""), yearBuilt: prev.yearBuilt || String(p.yearBuilt ?? "") }));
      setLookupState("done"); showToast("Property details loaded");
      setTimeout(() => setLookupState("idle"), 2500);
    } catch { setError("Property lookup is unavailable right now. You can continue manually."); setLookupState("idle"); }
  };

  const submit = async () => {
    for (let s = 0; s < 5; s++) { const [e, f] = validateStep(s); if (e) { setStep(s); failValidation(e, f); return; } }
    setError(""); setErrorField(""); setSubmitting(true);
    try {
      const captchaToken = await getRecaptchaTokenOrEmpty("seller_lead");
      const extras = [
        d.motivation && `Motivation: ${d.motivation}`, d.ownersOnTitle && `Owners on title: ${d.ownersOnTitle}`,
        d.mortgageHolder && `Mortgage holder: ${d.mortgageHolder}`, d.style && `Style: ${d.style}`,
        d.garage && `Garage: ${d.garage}`, d.driveway && `Driveway: ${d.driveway}`,
        d.conditionFlags.length && `Condition flags: ${d.conditionFlags.join(", ")}`,
        d.additions.filter(Boolean).length && `Additions: ${d.additions.filter(Boolean).join("; ")}`,
        d.defects.filter(Boolean).length && `Defects: ${d.defects.filter(Boolean).join("; ")}`,
        d.upgrades.filter(Boolean).length && `Upgrades: ${d.upgrades.filter(Boolean).join("; ")}`,
        d.owedItems.filter(Boolean).length && `Amounts owed: ${d.owedItems.filter(Boolean).join("; ")}`,
        d.anyLien && `Liens: ${d.anyLien}`, d.currentOnPayments && `Current on payments: ${d.currentOnPayments}`,
        d.amountReasoning && `Price basis: ${d.amountReasoning}`,
        d.priceNegotiable && `Price negotiable: ${d.priceNegotiable}`,
        d.quickCloseNegotiable && `Negotiable for cash/quick close: ${d.quickCloseNegotiable}`,
        d.ownershipStructure && `Ownership: ${d.ownershipStructure}`,
        d.decisionReady && `Ready to decide on offer: ${d.decisionReady}`,
        d.cantSellPlan && `If unable to sell: ${d.cantSellPlan}`,
        d.dealNotes && `Notes: ${d.dealNotes}`,
      ].filter(Boolean).join("\n");
      const payload = {
        captchaToken, first_name: d.firstName, last_name: d.lastName, email: d.email,
        cell_phone: d.cellPhone, work_phone: d.workPhone, property_address: [d.propertyAddress, d.propertyAddress2].filter(Boolean).join(", "),
        city: d.city, state: d.state, zip: d.zip, lead_source: d.leadSource, sell_timeline: d.sellTimeline,
        structural: d.structural, mechanical: d.mechanical, foundation: d.foundation,
        asking_price: asking || undefined, bedrooms: Number(d.bedrooms) || undefined, bathrooms: Number(d.bathrooms) || undefined,
        property_sqft: Number(d.propertySqft) || undefined, lot_sqft: Number(d.lotSqft) || undefined,
        mortgage_payment: money(d.mortgagePayment) || undefined, tax_amount: money(d.taxAmount) || undefined,
        insurance_amount: money(d.insuranceAmount) || undefined,
        estimated_arv: Math.round(arv) || undefined, estimated_repairs: repairs || undefined,
        estimated_profit: Math.round(profit) || undefined, deal_notes: extras,
      };
      const res = await fetch("/api/seller-lead", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await res.json().catch(() => null);
      if (!res.ok || !result?.success) {
        setError(res.status === 429 ? "Too many submissions from this connection. Please wait a few minutes and try again." : "Your submission could not be completed. Your draft is saved on this device — please try again, or call us at 302-468-7119.");
        return;
      }
      setSuccess("Thank you — your seller information has been received. A member of the iVIbeZ Solutions team will review the property and contact you to discuss next steps and a fair, no-obligation offer.");
      localStorage.removeItem(STORAGE_KEY); setD(EMPTY); setStep(0);
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    } catch { setError("Your submission could not be completed. Your draft is saved on this device — please try again, or call us at 302-468-7119."); }
    finally { setSubmitting(false); }
  };

  const AUTOCOMPLETE: Record<string, string> = {
    firstName: "given-name", lastName: "family-name", cellPhone: "tel", workPhone: "tel",
    email: "email", propertyAddress: "street-address", propertyAddress2: "address-line2",
    city: "address-level2", state: "address-level1", zip: "postal-code",
  };
  const field = ({ label, k, type = "text", req, placeholder, phone, moneyField }: { label: string; k: string; type?: string; req?: boolean; placeholder?: string; phone?: boolean; moneyField?: boolean }) => (
    <div className="sl-field">
      <label htmlFor={`sl-${k}`}>{label}{req && <> <span className="sl-req" aria-hidden="true">*</span><span className="sr-only">(required)</span></>}</label>
      <input id={`sl-${k}`} name={k} type={phone ? "tel" : type} required={req}
        value={String(d[k] ?? "")} placeholder={placeholder}
        autoComplete={AUTOCOMPLETE[k] ?? "off"}
        aria-invalid={errorField === k ? true : undefined}
        aria-describedby={errorField === k ? "sl-form-error" : undefined}
        onChange={e => set(k, phone ? fmtPhone(e.target.value) : e.target.value)}
        onBlur={moneyField ? e => { const n = money(e.target.value); if (n) set(k, fmt(n)); } : undefined} />
    </div>
  );
  const sel = ({ label, k, options }: { label: string; k: string; options: string[] }) => (
    <div className="sl-field"><label htmlFor={`sl-${k}`}>{label}</label>
      <select id={`sl-${k}`} value={String(d[k] ?? "")} onChange={e => set(k, e.target.value)}><option value="">Select…</option>{options.map(o => <option key={o}>{o}</option>)}</select></div>
  );
  const yesNo = ({ label, k }: { label: string; k: string }) => (
    <fieldset className="sl-field"><legend>{label}</legend><div className="sl-yesno">
      {["Yes", "No"].map(v => <button key={v} type="button" className={`sl-pill${d[k] === v ? " on" : ""}`} onClick={() => set(k, v)} aria-pressed={d[k] === v} aria-label={`${label}: ${v}`}>{v}</button>)}
    </div></fieldset>
  );
  const repeat = ({ label, k, hint }: { label: string; k: RepeatKey; hint: string }) => (
    <fieldset className="sl-field"><legend>{label}</legend><div className="sl-repeat">
      {d[k].map((v, i) => (<div className="sl-repeat-row" key={i}>
        <input value={v} placeholder={hint} aria-label={`${label} ${i + 1}`} onChange={e => { const arr = [...d[k]]; arr[i] = e.target.value; setD(p => ({ ...p, [k]: arr })); }} />
        <button type="button" className="sl-remove" aria-label={`Remove ${label} row ${i + 1}`} onClick={() => setD(p => ({ ...p, [k]: p[k].length > 1 ? p[k].filter((_, j) => j !== i) : [""] }))}>×</button>
      </div>))}
    </div><button type="button" className="sl-btn" aria-label={`Add another ${label} row`} onClick={() => setD(p => ({ ...p, [k]: [...p[k], ""] }))}>+ Add Row</button></fieldset>
  );

  return (
    <div className="sl-page">
      <section className="sl-hero">
        <div>
          <span className="sl-badge">Property Acquisition · Seller Intake</span>
          <h1>Sell Your Property with Confidence</h1>
          <p>Tell us about your property in five short steps. We review every submission personally and respond with a fair, no-obligation offer — in any condition, on a timeline that works for you. Your progress saves automatically on this device.</p>
          <div className="sl-actions">
            <button type="button" className="sl-btn sl-btn-green" onClick={() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(d)); showToast("Draft saved on this device"); }}>Save Draft</button>
            <button type="button" className="sl-btn" onClick={() => { if (!window.confirm("Clear the whole form and delete the saved draft on this device?")) return; localStorage.removeItem(STORAGE_KEY); setD(EMPTY); setStep(0); setError(""); setErrorField(""); setSuccess(""); showToast("Form cleared"); }}>Clear Form</button>
            <a className="sl-btn" href="tel:+13024687119">Call 302-468-7119</a>
          </div>
        </div>
        <div className="sl-stats">
          <div className="sl-stat"><div className="k">Readiness Score</div><div className="v">{score} / 100</div></div>
          <div className="sl-stat"><div className="k">Desired Timeline</div><div className="v">{d.sellTimeline || "Not set"}</div></div>
          <div className="sl-stat"><div className="k">Asking Price</div><div className="v">{fmt(asking)}</div></div>
          <div className="sl-stat"><div className="k">Property</div><div className="v">{d.city || d.propertyAddress || "Not set"}</div></div>
        </div>
      </section>

      <div className="sl-layout">
        <section className="sl-card">
          <div className="sl-form-top">
            <h2>Seller Lead Sheet</h2>
            <div className="sl-muted">iVIbeZ Solutions LLC · Confidential intake — Step {step + 1} of 5 · Fields marked <span aria-hidden="true">*</span> are required</div>
            <div className="sl-progress" role="progressbar" aria-label="Seller intake progress" aria-valuemin={1} aria-valuemax={5} aria-valuenow={step + 1} aria-valuetext={`Step ${step + 1} of 5: ${STEPS[step].name}`}>
              <span style={{ width: `${((step + 1) / 5) * 100}%` }} /></div>
            <div className="sl-steps">{STEPS.map((s, i) => (
              <button key={s.name} type="button" disabled={i > step}
                aria-current={i === step ? "step" : undefined}
                aria-label={i > step ? `Step ${i + 1}: ${s.name} (complete the earlier steps first)` : undefined}
                className={`sl-step${i === step ? " active" : i < step ? " done" : ""}`} onClick={() => { if (i < step) { setError(""); setErrorField(""); setStep(i); } }}>
                <span className="n">Step {i + 1}</span><span className="t">{s.name}</span></button>))}
            </div>
          </div>
          {success && <div className="sl-success" role="status">{success}</div>}
          {error && <div id="sl-form-error" className="sl-error" role="alert">{error}</div>}
          <div className="sl-body">
            <h3 ref={stepHeadingRef} tabIndex={-1}>{STEPS[step].title}</h3><p className="sl-section-sub">{STEPS[step].sub}</p>
            {step === 0 && (<>
              <div className="sl-grid3">{field({label:"Date", k:"date", type:"date" })}
                {sel({label:"How did you hear about us?", k:"leadSource", options:["Previous Customer", "Referral", "Website", "Call-In", "Social Media", "Driving for Dollars", "Direct Mail"] })}
                {field({label:"Work Phone", k:"workPhone", phone:true, placeholder:"(000) 000-0000" })}</div>
              <div className="sl-grid2">
                {field({label:"First Name", k:"firstName", req:true })}{field({label:"Last Name", k:"lastName", req:true })}
                {field({label:"Cell Phone", k:"cellPhone", req:true, phone:true, placeholder:"(000) 000-0000" })}
                {field({label:"Email Address", k:"email", req:true, type:"email", placeholder:"you@example.com" })}
                {field({label:"Owner(s) on Title", k:"ownersOnTitle", placeholder:"Full legal names" })}
                {field({label:"Mortgage Holder", k:"mortgageHolder", placeholder:"Bank or lender name" })}
              </div></>)}
            {step === 1 && (<>
              <div className="sl-grid2">
                <div className="sl-field"><label htmlFor="sl-propertyAddress">Property Address <span className="sl-req" aria-hidden="true">*</span><span className="sr-only">(required)</span></label>
                  <div className="sl-lookup"><input id="sl-propertyAddress" name="propertyAddress" ref={addressRef} required autoComplete="street-address"
                      value={d.propertyAddress} placeholder="Street address" onChange={e => set("propertyAddress", e.target.value)}
                      aria-invalid={errorField === "propertyAddress" ? true : undefined}
                      aria-describedby={errorField === "propertyAddress" ? "sl-form-error sl-address-hint" : "sl-address-hint"} />
                    <button type="button" className="sl-btn sl-btn-blue" disabled={lookupState === "loading"} onClick={lookup}>{lookupState === "loading" ? "Looking up…" : lookupState === "done" ? "Loaded" : "Lookup"}</button></div>
                  <div className="sl-hint" id="sl-address-hint">Lookup pre-fills beds, baths, size, and estimated value from public records.</div>
                  <span className="sr-only" role="status">{lookupState === "loading" ? "Looking up public records…" : lookupState === "done" ? "Public records loaded. Bedrooms, bathrooms, size and year built are filled in below." : ""}</span></div>
                {field({label:"Address Line 2", k:"propertyAddress2", placeholder:"Unit / Apt / Suite" })}
                {field({label:"City", k:"city" })}{field({label:"State", k:"state" })}{field({label:"ZIP Code", k:"zip" })}
                {sel({label:"Property Style", k:"style", options:["Single Family", "Townhome", "Condo", "Duplex", "Triplex", "Multi-Family"] })}
              </div>
              {(d.beds || d.estimatedValue) && (<div className="sl-auto"><h4>Public Records</h4>
                <p className="sl-hint">Bedrooms, bathrooms, size, and year built from public records are filled into the fields below — review and edit them there if anything is off.</p>
                <div className="sl-grid3">
                  {field({label:"Estimated Value", k:"estimatedValue", moneyField:true })}
                </div></div>)}
              <div className="sl-grid3">
                {field({label:"Year Built", k:"yearBuilt", type:"number" })}{field({label:"Property Sq Ft", k:"propertySqft", type:"number" })}{field({label:"Lot Sq Ft", k:"lotSqft", type:"number" })}
                {field({label:"Bedrooms", k:"bedrooms", type:"number" })}{field({label:"Bathrooms", k:"bathrooms", type:"number" })}
                {yesNo({label:"Garage", k:"garage" })}
              </div>{yesNo({label:"Driveway", k:"driveway" })}</>)}
            {step === 2 && (<>
              <div className="sl-grid3">
                {field({label:"Structural Condition", k:"structural", placeholder:"Good / Fair / Needs work" })}
                {field({label:"Mechanical Systems", k:"mechanical", placeholder:"HVAC, plumbing, electrical" })}
                {field({label:"Foundation", k:"foundation", placeholder:"Any concerns?" })}
              </div>
              <fieldset className="sl-field"><legend>Known Issues (select all that apply)</legend><div className="sl-checks">
                {FLAGS.map(f => (<label key={f} className="sl-check"><input type="checkbox" checked={d.conditionFlags.includes(f)}
                  onChange={e => setD(p => ({ ...p, conditionFlags: e.target.checked ? [...p.conditionFlags, f] : p.conditionFlags.filter(x => x !== f) }))} />{f}</label>))}
              </div></fieldset>
              <div className="sl-grid2">{repeat({label:"Additions", k:"additions", hint:"e.g., Sunroom added 2018" })}{repeat({label:"Defects", k:"defects", hint:"e.g., Ceiling leak in guest room" })}</div>
              {repeat({label:"Recent Upgrades", k:"upgrades", hint:"e.g., Kitchen remodel 2022" })}</>)}
            {step === 3 && (<>
              <div className="sl-grid3">
                {field({label:"Monthly Mortgage Payment", k:"mortgagePayment", moneyField:true, placeholder:"$0" })}
                {field({label:"Property Taxes (monthly)", k:"taxAmount", moneyField:true, placeholder:"$0" })}
                {field({label:"Insurance (monthly)", k:"insuranceAmount", moneyField:true, placeholder:"$0" })}
              </div>
              <div className="sl-grid2">
                {field({label:"Any Liens Against the Property?", k:"anyLien", placeholder:"Yes / No — details welcome" })}
                {field({label:"Current on Payments?", k:"currentOnPayments", placeholder:"Yes / No" })}
                {field({label:"Months Behind on Mortgage", k:"monthsBehindMortgage", type:"number" })}
                {field({label:"Amount Behind (Mortgage)", k:"amountBehindMortgage", moneyField:true, placeholder:"$0" })}
                {field({label:"Months of Back Taxes", k:"monthsBackTax", type:"number" })}
                {field({label:"Amount of Back Taxes", k:"amountBackTaxes", moneyField:true, placeholder:"$0" })}
              </div>
              {repeat({label:"What Is Owed on the Property? (mortgages, liens, taxes)", k:"owedItems", hint:"e.g., First mortgage balance" })}
              <div className="sl-grid2">
                {field({label:"First Mortgage Company", k:"mortgageCompany1" })}{field({label:"Second Mortgage Company", k:"mortgageCompany2" })}
                {field({label:"First Mortgage Rate", k:"interestRate1", placeholder:"e.g., 6.8%" })}{field({label:"Second Mortgage Rate", k:"interestRate2", placeholder:"e.g., 7%" })}
                {field({label:"First Loan: Fixed or Adjustable", k:"fixedAdjustable1" })}{field({label:"Second Loan: Fixed or Adjustable", k:"fixedAdjustable2" })}
              </div></>)}
            {step === 4 && (<>
              <div className="sl-grid2">
                {field({label:"What Is Prompting the Sale?", k:"motivation", req:true, placeholder:"Relocation, inheritance, repairs, downsizing…" })}
                {sel({label:"How Quickly Would You Like to Sell?", k:"sellTimeline", options:["ASAP", "Within 30 days", "1–3 months", "3–6 months", "No specific timeline"] })}
                {field({label:"Desired Price", k:"askingPrice", moneyField:true, placeholder:"$0" })}
                {field({label:"How Did You Arrive at That Price?", k:"amountReasoning", placeholder:"Comparable sales, repairs, payoff amount…" })}
                {yesNo({label:"Is the Price Negotiable?", k:"priceNegotiable" })}
                {yesNo({label:"Open to Negotiation for Cash & Quick Close?", k:"quickCloseNegotiable" })}
                {field({label:"Ownership Structure", k:"ownershipStructure", placeholder:"Personal name, LLC, trust…" })}
                {yesNo({label:"If We Make an Offer Today, Are You Ready to Decide?", k:"decisionReady" })}
              </div>
              <div className="sl-field"><label htmlFor="sl-cant">If the Property Does Not Sell, What Is Your Plan?</label>
                <textarea id="sl-cant" value={d.cantSellPlan} placeholder="Rent it, list with an agent, keep it, pass to family…" onChange={e => set("cantSellPlan", e.target.value)} /></div>
              <p className="sl-muted">By submitting, you agree to be contacted about your property. There is no obligation, and your information is never sold.</p>
            </>)}
          </div>
          <div className="sl-form-actions">
            <div className="sl-actions">
              <button type="button" className="sl-btn" disabled={step === 0} onClick={() => { setError(""); setErrorField(""); setStep(step - 1); }}>← Back</button>
              <button type="button" className="sl-btn" onClick={() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(d)); showToast("Draft saved on this device"); }}>Save Draft</button>
            </div>
            <div className="sl-actions">
              <span className="sl-muted">{savedAt}</span>
              {step < 4
                ? <button type="button" className="sl-btn sl-btn-blue" onClick={next}>Continue →</button>
                : <button type="button" className="sl-btn sl-btn-green" disabled={submitting} onClick={submit}>{submitting ? "Submitting…" : "Submit for Review"}</button>}
            </div>
          </div>
        </section>

        <aside className="sl-side">
          <div className="sl-card"><h3>Lead Evaluation</h3>
            <div className="sl-score"><div><div className="sl-muted">Readiness Score</div><div className="num">{score}</div></div>
              <span className={`sl-pill-badge ${score >= 70 ? "sl-high" : score >= 45 ? "sl-medium" : "sl-low"}`}>{score >= 70 ? "High" : score >= 45 ? "Medium" : "Low"}</span></div>
            <div className="sl-summary">
              <div><span>Estimated Value (ARV)</span><strong>{fmt(arv)}</strong></div>
              <div><span>Estimated Repairs</span><strong>{fmt(repairs)}</strong></div>
              <div><span>Indicative Offer Range Basis</span><strong>{fmt(offer)}</strong></div>
              <div><span>Seller Timeline</span><strong>{d.sellTimeline || "Not set"}</strong></div>
              <div><span>Property</span><strong>{[d.propertyAddress, d.city, d.state].filter(Boolean).join(", ") || "Not entered"}</strong></div>
            </div>
            <p className="sl-hint">Estimates are preliminary and for discussion only — your formal offer follows our review.</p>
          </div>
          <div className="sl-card"><h3>Intake Checklist</h3><div className="sl-checklist">
            {checks.map(([label, done]) => <div key={label} className={done ? "done" : ""}><span>{label}</span><strong>{done ? "Complete" : "Pending"}</strong></div>)}
          </div></div>
          <div className="sl-card"><h3>Additional Notes</h3>
            <div className="sl-field"><textarea aria-label="Additional notes" value={d.dealNotes} placeholder="Anything else we should know — access, tenants, deadlines, preferences…" onChange={e => set("dealNotes", e.target.value)} /></div>
            <div className="sl-hint">Notes are included with your submission and saved with your draft.</div>
          </div>
        </aside>
      </div>
      {toast && <div className="sl-toast" role="status">{toast}</div>}
    </div>
  );
}
