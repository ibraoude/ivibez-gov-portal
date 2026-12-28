"use client";
import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_LINKS } from "./content";
export default function PublicHeader(){
 const pathname=usePathname(); const [open,setOpen]=useState(false);
 return(<>
 <header className="navbar"><div className="container">
  <Link href="/" className="nav-logo" aria-label="iVIbeZ Solutions LLC — Home">
   {/* eslint-disable-next-line @next/next/no-img-element */}
   <img src="/logo.png" alt="iVIbeZ Solutions" className="nav-logo-img" />
   <span className="nav-logo-tagline">Your Partner in Property, Projects & Professional Services</span>
  </Link>
  <nav aria-label="Main"><ul className="nav-menu">
   {NAV_LINKS.map(l=><li key={l.href}><Link href={l.href} className={`nav-link${pathname===l.href?" active":""}`}>{l.label}</Link></li>)}
   <li><Link href="/contact" className="btn btn-primary btn-sm">Start a Conversation</Link></li><li><Link href="/login" className="nav-link">Portal Login</Link></li>
  </ul></nav>
  <button className="hamburger" aria-label="Menu" aria-expanded={open} onClick={()=>setOpen(!open)}><span/><span/><span/></button>
 </div></header>
 <nav aria-label="Mobile" className={`mobile-menu${open?" open":""}`}>
  {NAV_LINKS.map(l=><Link key={l.href} href={l.href} onClick={()=>setOpen(false)}>{l.label}</Link>)}
  <Link href="/contact" onClick={()=>setOpen(false)}>Start a Conversation</Link><Link href="/login" onClick={()=>setOpen(false)}>Portal Login</Link>
 </nav></>);
}
