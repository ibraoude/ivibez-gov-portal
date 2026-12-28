"use client";
import type { FormEvent } from "react";
import { EMAIL } from "./content";

export type LeadField = { name: string; label: string; type?: string; required?: boolean; textarea?: boolean };

/** Mailto lead form: opens visitor email app pre-filled. Nothing stored. */
export default function LeadForm({ subject, fields, submitLabel = "Open Email to Send" }: { subject: string; fields: LeadField[]; submitLabel?: string }) {
  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const body = fields.map((f) => `${f.label}: ${String(data.get(f.name) ?? "")}`).join("\n");
    window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }
  const input = "w-full rounded-[10px] border border-[#b9c9d6] bg-white px-3 py-3 text-[#17212b] outline-none focus:border-[#1B4FBC] focus:ring-4 focus:ring-[#BBDEFB] dark:border-white/15 dark:bg-neutral-900 dark:text-gray-100";
  return (
    <form onSubmit={handleSubmit} className="rounded-[14px] border border-[#dbe5ec] bg-white p-7 dark:border-white/10 dark:bg-white/5">
      <h2 className="text-[1.4rem] font-bold text-[#123A8F] dark:text-white">{subject}</h2>
      <p className="mt-1 text-sm text-[#5b6b7a] dark:text-gray-400">This form opens your email app with the message pre-filled to {EMAIL} — just press send there. Nothing is stored on this website.</p>
      {fields.map((f) => (
        <div key={f.name}>
          <label htmlFor={f.name} className="mb-1.5 mt-4 block font-bold text-[#123A8F] dark:text-white">{f.label}{f.required ? " *" : ""}</label>
          {f.textarea ? <textarea id={f.name} name={f.name} rows={5} required={f.required} className={input} /> : <input id={f.name} name={f.name} type={f.type ?? "text"} required={f.required} className={input} />}
        </div>
      ))}
      <p className="mt-5"><button type="submit" className="inline-block rounded-[10px] bg-[#2E7D32] px-5 py-3 font-bold text-white transition-colors hover:bg-[#43A047]">{submitLabel}</button></p>
    </form>
  );
}
