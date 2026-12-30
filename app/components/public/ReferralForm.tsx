"use client";
// app/components/public/ReferralForm.tsx — public referral system form
// (0035). Three modes, no account needed for any of them:
//   refer    — I am referring someone (seller $500 at closing, or a
//              service/general introduction).
//   link     — get/re-send my shareable referral code + link and my
//              private signed status link (emailed, never shown here).
//   referred — I arrived through someone's share link (?ref=CODE) and
//              am submitting my own details; credit goes to that code.
// Captcha/honeypot/rate-limit mirror the other public forms; the API
// (/api/referrals) does the real validation and all writes.
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";
import { REFERRAL_TYPE_LABELS, type ReferralType } from "@/lib/referrals/shared";

type Mode = "refer" | "link" | "referred";

const input =
  "w-full rounded-[2px] border border-[#7c8aa0] bg-white px-3 py-3 " +
  "text-[#17233b] focus:border-[#15803d] focus:ring-2 focus:ring-[#15803d]/40";
const labelCls = "mb-1.5 mt-5 block text-sm font-semibold text-[#0A1F44]";

function Field({
  id, label, required, ...props
}: {
  id: string; label: string; required?: boolean;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>
        {label} {required && (
          <><span aria-hidden="true">*</span>
          <span className="sr-only">(required)</span></>
        )}
      </label>
      <input id={id} required={required} className={input} {...props} />
    </div>
  );
}

export default function ReferralForm({ initialCode }: { initialCode?: string }) {
  const [mode, setMode] = useState<Mode>(initialCode ? "referred" : "refer");
  const [type, setType] = useState<ReferralType>("seller");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    code?: string; share_url?: string; duplicate?: boolean;
    already_on_file?: boolean;
  }>({});
  const [copied, setCopied] = useState(false);
  const sentRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (state === "sent") sentRef.current?.focus(); }, [state]);

  async function post(payload: Record<string, unknown>) {
    const recaptchaToken = await getRecaptchaTokenOrEmpty("referral");
    const res = await fetch("/api/referrals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, recaptchaToken }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Could not send. Please try again.");
    return json;
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const get = (n: string) => String(data.get(n) ?? "").trim();
    setState("sending");
    setError("");
    try {
      let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (mode === "link") {
        json = await post({
          action: "register",
          name: get("name"), email: get("email"),
          phone: get("phone"), company: get("company"),
          website: get("website"),
        });
      } else if (mode === "referred") {
        json = await post({
          action: "submit", via_share_link: true, code: initialCode,
          referral_type: type,
          referee_name: get("referee_name"),
          referee_email: get("referee_email"),
          referee_phone: get("referee_phone"),
          referee_company: get("referee_company"),
          service_interest: get("service_interest"),
          property_address: get("property_address"),
          message: get("message"),
          consent: data.get("consent") === "on",
          website: get("website"),
        });
      } else {
        json = await post({
          action: "submit",
          referral_type: type,
          referrer_name: get("referrer_name"),
          referrer_email: get("referrer_email"),
          referrer_phone: get("referrer_phone"),
          referee_name: get("referee_name"),
          referee_email: get("referee_email"),
          referee_phone: get("referee_phone"),
          referee_company: get("referee_company"),
          service_interest: get("service_interest"),
          property_address: get("property_address"),
          message: get("message"),
          consent: data.get("consent") === "on",
          website: get("website"),
        });
      }
      setResult(json);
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
        <h2 ref={sentRef} tabIndex={-1} className="text-[1.4rem] font-bold text-[#0A1F44]">
          {mode === "link" ? "Check your email"
            : result.already_on_file ? "Already on file"
            : "Referral received"}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[#5b6a84]">
          {mode === "link"
            ? "We emailed your referral code, your shareable link and your private status link to the address you gave. Use the status link any time to see where your referrals stand — no account needed."
            : result.already_on_file
              ? "You already referred this person and it is still open, so we kept your original referral — no duplicate was created. Your private status link was re-sent to your email."
              : result.duplicate
                ? "Thank you. This person or property was already referred earlier, so under the referral terms the earlier referral takes priority and no second reward is due. We still saved your submission and emailed you your private status link."
                : mode === "referred"
                  ? "Thank you — we received your details and credited the referral. Our team will follow up shortly, and a confirmation is on its way to your email."
                  : "Thank you — your referral is credited to you. We emailed you a private status link so you can track it and any reward, no account needed."}
        </p>
        {result.code && (
          <div className="mt-5 border border-[#d9dfe9] bg-[#f6f8fb] p-4">
            <p className="text-sm text-[#17233b]">
              Your referral code: <strong>{result.code}</strong>
            </p>
            {result.share_url && (
              <>
                <p className="mt-1 break-all text-sm text-[#5b6a84]">{result.share_url}</p>
                <button
                  type="button"
                  className="btn btn-primary mt-3"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(result.share_url as string);
                      setCopied(true);
                    } catch { setCopied(false); }
                  }}
                >
                  {copied ? "Link copied" : "Copy my referral link"}
                </button>
                <p className="mt-2 text-sm text-[#5b6a84]">
                  Share that link and every submission through it is
                  credited to you automatically.
                </p>
              </>
            )}
          </div>
        )}
        <p className="mt-5 text-sm">
          <Link href="/referral-terms" className="font-semibold text-[#15803d] underline">
            Read the referral terms
          </Link>
        </p>
      </div>
    );
  }

  const tabs: { id: Mode; label: string }[] = initialCode
    ? [{ id: "referred", label: "Submit my details" },
       { id: "refer", label: "Refer someone else" },
       { id: "link", label: "Get my own link" }]
    : [{ id: "refer", label: "Refer someone" },
       { id: "link", label: "Get my referral link" }];

  return (
    <form onSubmit={handleSubmit} className="border border-[#d9dfe9] border-t-2 border-t-[#0A1F44] bg-white p-8">
      <h2 className="text-[1.4rem] font-bold text-[#0A1F44]">
        {mode === "link" ? "Get your referral link"
          : mode === "referred" ? "You were referred to iVIbeZ"
          : "Refer someone to iVIbeZ"}
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-[#5b6a84]">
        {mode === "link"
          ? "Enter your details and we will email your personal referral code, a link you can share, and a private status page. No account needed."
          : mode === "referred"
            ? `Someone shared their iVIbeZ referral link with you (code ${initialCode}). Tell us what you need and we will follow up — no account needed.`
            : "Refer a property seller and earn $500 when their deal closes and funds. Referring a service client? Submit them here too — any reward is confirmed with you in writing."}{" "}
        Fields marked <span aria-hidden="true">*</span> are required.
      </p>

      <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Referral form mode">
        {tabs.map((t) => (
          <button
            key={t.id} type="button" aria-pressed={mode === t.id}
            onClick={() => { setMode(t.id); setError(""); }}
            className={`min-h-11 rounded-[2px] px-4 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#15803d] ${
              mode === t.id
                ? "bg-[#0A1F44] text-white"
                : "border border-[#7c8aa0] bg-white text-[#17233b]"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {mode === "link" ? (
        <>
          <Field id="ref-name" name="name" label="Your name" required autoComplete="name" />
          <Field id="ref-email" name="email" label="Your email" type="email" required autoComplete="email" />
          <Field id="ref-phone" name="phone" label="Your phone (optional)" type="tel" autoComplete="tel" />
          <Field id="ref-company" name="company" label="Company (optional)" autoComplete="organization" />
        </>
      ) : (
        <>
          <div>
            <label htmlFor="ref-type" className={labelCls}>
              {mode === "referred" ? "What do you need?" : "What are you referring?"}{" "}
              <span aria-hidden="true">*</span>
              <span className="sr-only">(required)</span>
            </label>
            <select
              id="ref-type" value={type} required className={input}
              onChange={(e) => setType(e.target.value as ReferralType)}
            >
              {(Object.keys(REFERRAL_TYPE_LABELS) as ReferralType[]).map((t) => (
                <option key={t} value={t}>
                  {t === "seller" ? "Property seller — earn $500 at closing"
                    : REFERRAL_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>

          {mode === "refer" && (
            <fieldset className="mt-2">
              <legend className="mt-5 text-base font-bold text-[#0A1F44]">Your details (the referrer)</legend>
              <Field id="referrer-name" name="referrer_name" label="Your name" required autoComplete="name" />
              <Field id="referrer-email" name="referrer_email" label="Your email" type="email" required autoComplete="email" />
              <Field id="referrer-phone" name="referrer_phone" label="Your phone (optional)" type="tel" autoComplete="tel" />
            </fieldset>
          )}

          <fieldset className="mt-2">
            <legend className="mt-5 text-base font-bold text-[#0A1F44]">
              {mode === "referred" ? "Your details" : "Who you are referring"}
            </legend>
            <Field id="referee-name" name="referee_name"
              label={mode === "referred" ? "Your name" : "Their name"} required
              autoComplete={mode === "referred" ? "name" : "off"} />
            <Field id="referee-email" name="referee_email"
              label={mode === "referred" ? "Your email" : "Their email"}
              type="email" required={type !== "seller" || mode === "referred"}
              autoComplete={mode === "referred" ? "email" : "off"} />
            <Field id="referee-phone" name="referee_phone"
              label={mode === "referred" ? "Your phone" : "Their phone"}
              type="tel" autoComplete={mode === "referred" ? "tel" : "off"} />
            {type === "seller" ? (
              <Field id="property-address" name="property_address"
                label="Property address" autoComplete="street-address" />
            ) : (
              <>
                <Field id="referee-company" name="referee_company"
                  label={mode === "referred" ? "Your company / organization" : "Their company / organization"}
                  autoComplete="organization" />
                <Field id="service-interest" name="service_interest"
                  label="Service needed (e.g. janitorial, facility support)" />
              </>
            )}
            <div>
              <label htmlFor="ref-message" className={labelCls}>
                Notes {mode === "referred" ? "for our team" : "about this referral"} (optional)
              </label>
              <textarea id="ref-message" name="message" rows={4} className={input} />
            </div>
          </fieldset>

          <div className="mt-5 flex items-start gap-3">
            <input
              id="ref-consent" name="consent" type="checkbox" required
              className="mt-1 h-5 w-5 shrink-0 accent-[#15803d]"
            />
            <label htmlFor="ref-consent" className="text-sm leading-relaxed text-[#17233b]">
              {mode === "referred"
                ? "I confirm iVIbeZ Solutions LLC may contact me about this referral. "
                : "I confirm this person gave me permission to share their contact details with iVIbeZ Solutions LLC. "}
              <span aria-hidden="true">*</span>
              <span className="sr-only">(required)</span>{" "}
              I agree to the{" "}
              <Link href="/referral-terms" className="font-semibold text-[#15803d] underline">
                referral terms
              </Link>.
            </label>
          </div>
        </>
      )}

      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
      {state === "error" && (
        <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      <p className="mt-5">
        <button type="submit" className="btn btn-primary" disabled={state === "sending"}>
          {state === "sending" ? "Sending…"
            : mode === "link" ? "Email my referral link"
            : mode === "referred" ? "Submit my details"
            : "Submit referral"}
        </button>
      </p>
    </form>
  );
}
