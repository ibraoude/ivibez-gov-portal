import type { Metadata } from "next";
import { seoMetadata } from "@/lib/seo";
import Link from "next/link";
import PublicShell from "@/app/components/public/PublicShell";
import RequestServiceForm from "./RequestServiceForm";
export const metadata: Metadata = { title: "Request a Service", description: "Request iVIbeZ services as a company or individual — no account needed." };
export default function Page(){return(<PublicShell>
<section className="svc-hero"><div className="container"><div className="section-label" style={{color:"#7ee2a8"}}>Request a Service</div>
<h1 style={{color:"#fff"}}>Tell us what you need. No account required.</h1>
<p style={{color:"#dbeafe",maxWidth:720}}>For commercial companies, government teams, and individuals. Submit the form and we reply by email — or create a free account to track your request in the client portal.</p>
<p style={{display:"flex",gap:12,flexWrap:"wrap"}}><Link href="/signup" className="btn btn-primary">Create account to track</Link><Link href="/login" className="btn btn-outline-white">Log in</Link></p>
</div></section>
<section className="svc-section"><div className="container" style={{maxWidth:860}}><RequestServiceForm/></div></section>
</PublicShell>)}
