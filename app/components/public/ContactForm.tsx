"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";

const labelClass = "mb-1.5 mt-5 block text-sm font-semibold text-[#0A1F44]";
const inputClass =
  "w-full rounded-[2px] border border-[#7c8aa0] bg-white px-3 py-3 text-[#17233b] focus:border-[#15803d] focus:ring-2 focus:ring-[#15803d]/40";

/**
 * Contact form: saves to the dashboard Inbox (and CRM as a lead) via
 * /api/contact, emails Contact@ivibezsolutions.com, and sends the visitor
 * a confirmation. No mailto / "Open email to send".
 */
export default function ContactForm() {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  // IV-13: move focus to the confirmation so it is announced/found.
  useEffect(() => { if (state === "sent") sentHeadingRef.current?.focus(); }, [state]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const get = (name: string) => String(data.get(name) ?? "").trim();
    setState("sending");
    setError("");
    try {
      const recaptchaToken = await getRecaptchaTokenOrEmpty("contact");
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: get("name"),
          company: get("organization"),
          email: get("email"),
          phone: get("phone"),
          service: get("service"),
          message: get("message"),
          website: get("website"),
          recaptchaToken,
          source_page: window.location.pathname,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not send. Please try again.");
      setState("sent");
      form.reset();
    } catch (err) {
      setState("error");
      setError(err instanceof Error ? err.message : "Could not send. Please try again.");
    }
  }

  if (state === "sent") {
    return (
      <div role="status" className="border border-[#d9dfe9] border-t-2 border-t-[#15803d] bg-white p-8">
        <h2 ref={sentHeadingRef} tabIndex={-1} className="text-[1.4rem] font-bold text-[#0A1F44]">Message sent</h2>
        <p className="mt-2 text-sm leading-relaxed text-[#5b6a84]">
          Thank you — your message was received and a confirmation was sent to
          your email. We will reply shortly. For anything urgent, call 302-468-7119.
        </p>
        <p className="mt-5">
          <button type="button" className="btn btn-primary" onClick={() => setState("idle")}>
            Send another message
          </button>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="border border-[#d9dfe9] border-t-2 border-t-[#0A1F44] bg-white p-8">
      <h2 className="text-[1.4rem] font-bold text-[#0A1F44]">Send an inquiry</h2>
      <p className="mt-1 text-sm leading-relaxed text-[#5b6a84]">
        Send us a message and we will reply by email. You will receive a confirmation right away.
        Fields marked <span aria-hidden="true">*</span> are required.
      </p>
      <label htmlFor="contact-name" className={labelClass}>Your name <span aria-hidden="true">*</span><span className="sr-only">(required)</span></label>
      <input id="contact-name" name="name" required autoComplete="name" className={inputClass} />
      <label htmlFor="contact-organization" className={labelClass}>Organization</label>
      <input id="contact-organization" name="organization" autoComplete="organization" className={inputClass} />
      <label htmlFor="contact-email" className={labelClass}>Your email <span aria-hidden="true">*</span><span className="sr-only">(required)</span></label>
      <input id="contact-email" name="email" type="email" required autoComplete="email" className={inputClass} />
      <label htmlFor="contact-phone" className={labelClass}>Phone</label>
      <input id="contact-phone" name="phone" type="tel" autoComplete="tel" className={inputClass} />
      <label htmlFor="contact-service" className={labelClass}>Service needed</label>
      <select id="contact-service" name="service" className={inputClass}>
        <option>Janitorial Services</option>
        <option>Facility Support Services</option>
        <option>Paper &amp; Janitorial Supplies</option>
        <option>Secure Data Destruction</option>
        <option>Waste Collection Support</option>
        <option>Professional &amp; Data Services</option>
        <option>Government Contracting</option>
        <option>Other</option>
      </select>
      <label htmlFor="contact-message" className={labelClass}>Message <span aria-hidden="true">*</span><span className="sr-only">(required)</span></label>
      <textarea id="contact-message" name="message" rows={6} required
        placeholder="Site location, scope, frequency, and timeline..." className={inputClass} />
      {/* Honeypot: display:none keeps it out of tab order and the a11y tree */}
      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" />
      {state === "error" && (
        <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      )}
      <p className="mt-5">
        <button type="submit" className="btn btn-primary" disabled={state === "sending"}>
          {state === "sending" ? "Sending…" : "Send Message"}
        </button>
      </p>
    </form>
  );
}
