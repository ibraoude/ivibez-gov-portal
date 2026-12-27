"use client";

import type { FormEvent } from "react";
import { EMAIL } from "./content";

const labelClass =
  "mb-1.5 mt-4 block font-bold text-[#0a2342] dark:text-white";
const inputClass =
  "w-full rounded-[10px] border border-[#b9c9d6] bg-white px-3 py-3 text-[#17212b] outline-none transition-shadow focus:border-[#0e7c86] focus:ring-4 focus:ring-[#bfeef1] dark:border-white/15 dark:bg-neutral-900 dark:text-gray-100 dark:focus:ring-[#0e7c86]/40";

/**
 * Mailto-based inquiry form: submitting opens the visitor's email app
 * with the message pre-filled. Nothing is stored on this website.
 */
export default function ContactForm() {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const get = (name: string) => String(data.get(name) ?? "");

    const subject = encodeURIComponent(
      `iVIbeZ inquiry: ${get("service") || "General"}`,
    );
    const body = encodeURIComponent(
      [
        `Name: ${get("name")}`,
        `Organization: ${get("organization")}`,
        `Email: ${get("email")}`,
        `Phone: ${get("phone")}`,
        `Service needed: ${get("service")}`,
        "",
        get("message"),
      ].join("\n"),
    );

    window.location.href = `mailto:${EMAIL}?subject=${subject}&body=${body}`;
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-[14px] border border-[#dbe5ec] bg-white p-7 dark:border-white/10 dark:bg-white/5"
    >
      <h2 className="text-[1.4rem] font-bold text-[#0a2342] dark:text-white">
        Send an inquiry
      </h2>
      <p className="mt-1 text-sm text-[#5b6b7a] dark:text-gray-400">
        This form opens your email app with the message pre-filled to {EMAIL}{" "}
        — just press send there. Nothing is stored on this website.
      </p>

      <label htmlFor="name" className={labelClass}>
        Your name *
      </label>
      <input id="name" name="name" required autoComplete="name" className={inputClass} />

      <label htmlFor="organization" className={labelClass}>
        Organization
      </label>
      <input
        id="organization"
        name="organization"
        autoComplete="organization"
        className={inputClass}
      />

      <label htmlFor="email" className={labelClass}>
        Your email *
      </label>
      <input
        id="email"
        name="email"
        type="email"
        required
        autoComplete="email"
        className={inputClass}
      />

      <label htmlFor="phone" className={labelClass}>
        Phone
      </label>
      <input
        id="phone"
        name="phone"
        type="tel"
        autoComplete="tel"
        className={inputClass}
      />

      <label htmlFor="service" className={labelClass}>
        Service needed
      </label>
      <select id="service" name="service" className={inputClass}>
        <option>Janitorial Services</option>
        <option>Facility Support Services</option>
        <option>Paper &amp; Janitorial Supplies</option>
        <option>Secure Data Destruction</option>
        <option>Waste Collection Support</option>
        <option>Professional &amp; Data Services</option>
        <option>Government Contracting</option>
        <option>Other</option>
      </select>

      <label htmlFor="message" className={labelClass}>
        Message *
      </label>
      <textarea
        id="message"
        name="message"
        rows={6}
        required
        placeholder="Site location, scope, frequency, and timeline..."
        className={inputClass}
      />

      <p className="mt-5">
        <button
          type="submit"
          className="inline-block rounded-[10px] bg-[#0e7c86] px-5 py-3 font-bold text-white transition-colors hover:bg-[#14a3ad]"
        >
          Open Email to Send
        </button>
      </p>
    </form>
  );
}
