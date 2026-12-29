"use client";

// Public contractor/vendor application. POSTs to /api/contractor-applications
// (rate-limited, honeypot, service-role insert into contractor_applications,
// inbox + email notification to Contact@ivibezsolutions.com). Approved
// applicants get a contractor record + vendor invitation from the admin
// review page. No account needed to apply.

import { useEffect, useRef, useState, type FormEvent } from "react";
import PublicShell, { eyebrow, heroSection, wrap } from "../components/public/PublicShell";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";

const labelClass = "mb-1.5 mt-5 block text-sm font-semibold text-[#0A1F44]";
const inputClass =
  "w-full rounded-[2px] border border-[#7c8aa0] bg-white px-3 py-3 text-[#17233b] focus:border-[#15803d] focus:ring-2 focus:ring-[#15803d]/40";

const TRADES = [
  "Janitorial / custodial", "Facility maintenance", "Waste & recycling",
  "Paper & consumables supply", "Secure data destruction / shredding",
  "Landscaping / grounds", "Construction / trades", "Logistics / hauling",
  "Professional services", "IT services", "Other",
];

export default function ContractorApplyPage() {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  const [form, setForm] = useState({
    company_name: "", contact_name: "", email: "", phone: "", trade: "",
    service_area: "", license_info: "", insurance_info: "", experience: "",
    website: "", hp: "", consent: false,
  });
  const sentRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (state === "sent") sentRef.current?.focus(); }, [state]);

  const set = (k: keyof typeof form) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setForm({ ...form, [k]: e.target.type === "checkbox"
        ? (e.target as HTMLInputElement).checked : e.target.value });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (state === "sending") return;
    setState("sending"); setError("");
    try {
      const recaptchaToken = await getRecaptchaTokenOrEmpty("contractor_apply");
      const res = await fetch("/api/contractor-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company_name: form.company_name, contact_name: form.contact_name,
          email: form.email, phone: form.phone, trade: form.trade,
          service_area: form.service_area, license_info: form.license_info,
          insurance_info: form.insurance_info, experience: form.experience,
          website: form.website, hp: form.hp, recaptchaToken,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not submit your application.");
      setState("sent");
    } catch (err) {
      setState("error");
      setError(err instanceof Error ? err.message
        : "Could not submit your application. Please call 302-468-7119.");
    }
  }

  return (
    <PublicShell>
      <section className={heroSection}>
        <div className={wrap}>
          <div className={eyebrow}>Work with iVIbeZ</div>
          <h1>Apply as a contractor / vendor</h1>
          <p className="lead">
            iVIbeZ Solutions LLC primes facility, janitorial, waste, paper-supply
            and secure-destruction work across MD, DE, VA, DC, PA and NJ, with
            vetted subcontractors performing on site. Tell us about your company
            and we will review your application.
          </p>
        </div>
      </section>

      <section className="page-body">
        <div className={`${wrap} max-w-3xl`}>
          {state === "sent" ? (
            <div className="rounded border border-emerald-200 bg-emerald-50 p-6">
              <h2 ref={sentRef} tabIndex={-1} className="text-xl font-bold text-[#0a1f44]">
                Application received
              </h2>
              <p className="mt-2 text-[#17233b]">
                Thank you — we have your application and sent a confirmation to{" "}
                {form.email}. Our team reviews every application; if approved,
                you will receive an invitation to the contractor portal. For
                anything urgent, call 302-468-7119.
              </p>
            </div>
          ) : (
            <form onSubmit={onSubmit} noValidate={false}>
              {state === "error" && (
                <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {error}
                </p>
              )}
              {/* Honeypot: hidden from people, bots fill it. */}
              <div className="sr-only" aria-hidden="true">
                <label htmlFor="hp">Leave this field empty</label>
                <input id="hp" name="hp" type="text" tabIndex={-1} autoComplete="off"
                  value={form.hp} onChange={set("hp")} />
              </div>

              <div className="grid gap-x-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="company_name" className={labelClass}>Company name *</label>
                  <input id="company_name" required autoComplete="organization"
                    className={inputClass} value={form.company_name} onChange={set("company_name")} />
                </div>
                <div>
                  <label htmlFor="contact_name" className={labelClass}>Contact name *</label>
                  <input id="contact_name" required autoComplete="name"
                    className={inputClass} value={form.contact_name} onChange={set("contact_name")} />
                </div>
                <div>
                  <label htmlFor="email" className={labelClass}>Email *</label>
                  <input id="email" type="email" required autoComplete="email"
                    className={inputClass} value={form.email} onChange={set("email")} />
                </div>
                <div>
                  <label htmlFor="phone" className={labelClass}>Phone</label>
                  <input id="phone" type="tel" autoComplete="tel"
                    className={inputClass} value={form.phone} onChange={set("phone")} />
                </div>
                <div>
                  <label htmlFor="trade" className={labelClass}>Trade / services *</label>
                  <input id="trade" required className={inputClass} list="trade-options"
                    placeholder="Start typing or pick a suggestion"
                    value={form.trade} onChange={set("trade")} />
                  <datalist id="trade-options">
                    {TRADES.map((t) => <option key={t} value={t} />)}
                  </datalist>
                </div>
                <div>
                  <label htmlFor="service_area" className={labelClass}>Service area</label>
                  <input id="service_area" className={inputClass}
                    placeholder="e.g. Anne Arundel &amp; Baltimore County, MD"
                    value={form.service_area} onChange={set("service_area")} />
                </div>
              </div>

              <label htmlFor="license_info" className={labelClass}>Licenses / certifications</label>
              <textarea id="license_info" rows={2} className={inputClass}
                placeholder="License type, number and expiry; certifications held"
                value={form.license_info} onChange={set("license_info")} />

              <label htmlFor="insurance_info" className={labelClass}>Insurance</label>
              <textarea id="insurance_info" rows={2} className={inputClass}
                placeholder="General liability / workers' comp carrier, limits and expiry"
                value={form.insurance_info} onChange={set("insurance_info")} />

              <label htmlFor="experience" className={labelClass}>Experience</label>
              <textarea id="experience" rows={4} className={inputClass}
                placeholder="Years in business, crew size, similar contracts or clients, equipment"
                value={form.experience} onChange={set("experience")} />

              <label htmlFor="website" className={labelClass}>Website</label>
              <input id="website" type="text" inputMode="url" autoComplete="url"
                className={inputClass} placeholder="yourcompany.com"
                value={form.website} onChange={set("website")} />

              <label className="mt-6 flex items-start gap-3 text-sm text-[#17233b]">
                <input type="checkbox" required checked={form.consent} onChange={set("consent")}
                  className="mt-1 h-4 w-4 shrink-0" />
                <span>
                  I confirm the information above is accurate and iVIbeZ Solutions LLC
                  may contact me about subcontracting opportunities. *
                </span>
              </label>

              <button type="submit" disabled={state === "sending"}
                className="mt-6 w-full rounded bg-[#0a1f44] px-6 py-3 font-semibold text-white hover:bg-[#12306b] disabled:opacity-50 sm:w-auto">
                {state === "sending" ? "Submitting…" : "Submit application"}
              </button>
              <p className="mt-3 text-sm text-slate-600">
                Prefer to talk first? Call 302-468-7119 or email Contact@ivibezsolutions.com.
              </p>
            </form>
          )}
        </div>
      </section>
    </PublicShell>
  );
}
