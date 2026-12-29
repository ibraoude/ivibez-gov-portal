"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";

export type LeadField = { name: string; label: string; type?: string; required?: boolean; textarea?: boolean; autoComplete?: string };

/** IV-13 / 1.3.5: infer the autocomplete token from the field name. */
const AUTOCOMPLETE: Record<string, string> = {
  name: "name", full_name: "name", first_name: "given-name", last_name: "family-name",
  email: "email", phone: "tel", company: "organization", organization: "organization",
  address: "street-address", street_address: "street-address", city: "address-level2",
  state: "address-level1", zip: "postal-code", zip_code: "postal-code", postal_code: "postal-code",
};

/**
 * Lead form: saves to the dashboard Inbox + CRM via /api/contact and emails
 * Contact@ivibezsolutions.com with a confirmation to the sender. No mailto.
 * Generic fields are packed into the message; name/email/phone are lifted
 * out when the field names match.
 */
export default function LeadForm({ subject, fields, submitLabel = "Send Message" }: { subject: string; fields: LeadField[]; submitLabel?: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (state === "sent") sentHeadingRef.current?.focus(); }, [state]);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const get = (n: string) => String(data.get(n) ?? "").trim();
    const pick = (...names: string[]) => names.map(get).find(Boolean) ?? "";
    const message = fields
      .map((f) => `${f.label}: ${get(f.name)}`)
      .filter((line) => !line.endsWith(": "))
      .join("\n");
    setState("sending");
    setError("");
    try {
      const recaptchaToken = await getRecaptchaTokenOrEmpty("contact");
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // yourname/youremail: referral form (sender is the referrer;
          // seller details stay in the packed message).
          name: pick("name", "full_name", "first_name", "yourname") || "Website visitor",
          email: pick("email", "youremail"),
          phone: pick("phone"),
          company: pick("company", "organization"),
          service: subject,
          subject,
          message,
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

  const input = "w-full rounded-[2px] border border-[#7c8aa0] bg-white px-3 py-3 text-[#17233b] focus:border-[#15803d] focus:ring-2 focus:ring-[#15803d]/40";

  if (state === "sent") {
    return (
      <div role="status" className="border border-[#d9dfe9] border-t-2 border-t-[#15803d] bg-white p-8">
        <h2 ref={sentHeadingRef} tabIndex={-1} className="text-[1.4rem] font-bold text-[#0A1F44]">Message sent</h2>
        <p className="mt-2 text-sm leading-relaxed text-[#5b6a84]">
          Thank you — your message was received and a confirmation was sent to your email.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="border border-[#d9dfe9] border-t-2 border-t-[#0A1F44] bg-white p-8">
      <h2 className="text-[1.4rem] font-bold text-[#0A1F44]">{subject}</h2>
      <p className="mt-1 text-sm leading-relaxed text-[#5b6a84]">
        Send us a message and we will reply by email. You will receive a confirmation right away.
        {fields.some((f) => f.required) && <> Fields marked <span aria-hidden="true">*</span> are required.</>}
      </p>
      {fields.map((f) => {
        const id = `lead-${uid}-${f.name}`;
        const autoComplete = f.autoComplete ?? AUTOCOMPLETE[f.name];
        const type = f.type ?? (f.name === "email" ? "email" : f.name === "phone" ? "tel" : "text");
        return (
        <div key={f.name}>
          <label htmlFor={id} className="mb-1.5 mt-5 block text-sm font-semibold text-[#0A1F44]">
            {f.label} {f.required && <><span aria-hidden="true">*</span><span className="sr-only">(required)</span></>}
          </label>
          {f.textarea
            ? <textarea id={id} name={f.name} rows={5} required={f.required} autoComplete={autoComplete} className={input} />
            : <input id={id} name={f.name} type={type} required={f.required} autoComplete={autoComplete} className={input} />}
        </div>
        );
      })}
      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" />
      {state === "error" && (
        <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      )}
      <p className="mt-5">
        <button type="submit" className="btn btn-primary" disabled={state === "sending"}>
          {state === "sending" ? "Sending…" : submitLabel}
        </button>
      </p>
    </form>
  );
}
