"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { getRecaptchaTokenOrEmpty } from "@/lib/security/recaptcha-client";
const GOV_ENTITIES=["Federal agency","State","County","City / Municipality","School district","Public authority / utility","Military installation","Other"];
const SERVICES=["Professional Services","Property & Real Estate Services","Facility Solutions / Janitorial","Government Contracting","Technology / IT Services","Secure Data Destruction","Paper & Facility Supplies","Environmental / Waste Support","Construction & Renovation Support","Other / Not sure"];
const input="w-full rounded-lg border border-gray-500 px-3 py-3 text-base";
export default function RequestServiceForm(){
 const [type,setType]=useState("commercial"); const [service,setService]=useState(""); useEffect(()=>{const s=new URLSearchParams(window.location.search).get("service"); if(s&&SERVICES.includes(s)) setService(s);},[]); const [busy,setBusy]=useState(false);
 const [done,setDone]=useState<string|null>(null); const [error,setError]=useState("");
 async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();setBusy(true);setError("");
  const fd=new FormData(e.currentTarget); const body:Record<string,unknown>={...Object.fromEntries(fd.entries()),recaptchaToken:await getRecaptchaTokenOrEmpty("service_request")};
  try{const r=await fetch("/api/service-request",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||"Could not submit. Please call 302-468-7119.");
   setDone(d.tracking_id||"received");}catch(err){setError(err instanceof Error?err.message:"Could not submit.");}finally{setBusy(false)}}
 if(done) return <div role="status" className="rounded-2xl border border-emerald-300 bg-emerald-50 p-6">
  <h2 className="text-2xl font-bold">Request received</h2>
  <p className="mt-2">Tracking reference: <strong>{done}</strong>. We emailed you a confirmation and notified our team at Contact@ivibezsolutions.com.</p>
  <p className="mt-2">Want to track status online? <Link className="font-semibold underline" href="/signup">Create a free account</Link> with the same email, or <Link className="font-semibold underline" href="/login">log in</Link>.</p></div>;
 return <form onSubmit={submit} className="grid gap-4 rounded-2xl bg-white p-5 shadow sm:p-8">
  <fieldset><legend className="mb-2 font-semibold">I am requesting as</legend>
   <div className="flex flex-wrap gap-2">{[["commercial","Commercial company"],["individual","Individual"],["government","Government / agency"]].map(([v,l])=>
   <label key={v} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 py-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#15803d] ${type===v?"bg-[#0a1f44] text-white":"bg-white"}`}>
    <input className="sr-only" type="radio" name="requester_type" value={v} checked={type===v} onChange={()=>setType(v)}/>{l}</label>)}</div></fieldset>
  <div className="grid gap-4 sm:grid-cols-2">
   <label>Full name *<input required name="name" autoComplete="name" className={input}/></label>
   {type==="commercial"&&<label>Company *<input required name="company" autoComplete="organization" className={input}/></label>}
   {type==="government"&&<>
    <label>Type of government entity *<select required name="gov_entity_type" className={input} defaultValue=""><option value="" disabled>Select entity type</option>{GOV_ENTITIES.map(g=><option key={g}>{g}</option>)}</select></label>
    <label>Agency / entity name *<input required name="gov_entity_name" autoComplete="organization" placeholder="e.g. Department, county, city, school district" className={input}/></label>
    <label>Solicitation number (optional)<input name="solicitation_number" placeholder="RFQ / RFP / IFB number if known" className={input}/></label>
   </>}
   <label>Email *<input required type="email" name="email" autoComplete="email" className={input}/></label>
   <label>Phone<input type="tel" name="phone" autoComplete="tel" className={input}/></label>
   <label>Service needed *<select required name="service" className={input} value={service} onChange={e=>setService(e.target.value)}><option value="" disabled>Select a service</option>{SERVICES.map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Location / service area<input name="location" placeholder="City, State" className={input}/></label>
   <label>Timeline<select name="timeline" className={input}><option>As soon as possible</option><option>Within 2 weeks</option><option>Within 1–3 months</option><option>Planning / quote only</option></select></label>
   <label>Budget range (optional)<select name="budget" className={input}><option>Not sure yet</option><option>Under $1,000</option><option>$1,000–$10,000</option><option>$10,000–$50,000</option><option>$50,000+</option></select></label>
  </div>
  <label>Describe what you need *<textarea required name="description" rows={6} className={input} placeholder="Scope, site size, frequency, deadlines, anything that helps us quote accurately."/></label>
  <input type="text" name="hp" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true"/>
  <label className="flex gap-2 text-sm"><input required type="checkbox" name="consent" className="mt-1"/> I agree iVIbeZ may contact me about this request by email or phone.</label>
  {error&&<p role="alert" className="text-red-700">{error}</p>}
  <button disabled={busy} className="rounded-xl bg-green-700 px-6 py-3 font-semibold text-white disabled:opacity-50">{busy?"Submitting…":"Submit service request — no account needed"}</button>
  <p className="text-sm text-gray-600">Prefer an account? <Link href="/signup" className="font-semibold underline">Sign up</Link> or <Link href="/login" className="font-semibold underline">log in</Link> to track requests in the client portal. No organization join needed.</p>
 </form>}
