import Link from "next/link";
import { CAGE, EMAIL, FOOTER_LINKS, NAV_LINKS, PHONE_DISPLAY, PHONE_HREF, UEI } from "./content";
export default function PublicFooter(){
 const year=new Date().getFullYear();
 return(<footer className="hybrid-footer"><div className="footer-top-bar"/><div className="footer-wrapper">
  <div className="footer-col"><h3>iVIbeZ Solutions LLC</h3><p className="tagline">Empowering Businesses. Closing Deals. Delivering Results.</p>
  <p>Property, facility, professional, technology, and government solutions for homeowners, businesses, commercial organizations, and government agencies.</p>
  <p>SAM.gov Registered · UEI: {UEI} · CAGE: {CAGE}</p>
  <a href="/capability-statement.pdf" className="capability-btn">Capability Statement (PDF)</a></div>
  <div className="footer-col"><h4>Pages</h4>{NAV_LINKS.map(l=><Link key={l.href} href={l.href}>{l.label}</Link>)}<Link href="/login">Portal Login</Link></div>
  <div className="footer-col"><h4>Services</h4>{FOOTER_LINKS.slice(0,6).map(l=><Link key={l.href} href={l.href}>{l.label}</Link>)}</div>
  <div className="footer-col"><h4>Contact</h4><a href={PHONE_HREF}>{PHONE_DISPLAY}</a><a href={`mailto:${EMAIL}`}>{EMAIL}</a><p>Glen Burnie, Maryland</p>{FOOTER_LINKS.slice(6).map(l=><Link key={l.href} href={l.href}>{l.label}</Link>)}</div>
 </div><div className="footer-bottom"><div className="footer-bottom-inner"><span>© {year} iVIbeZ Solutions LLC. All rights reserved.</span><span><Link href="/privacy">Privacy</Link> · <Link href="/terms-of-use">Terms of Use</Link></span></div></div></footer>);
}
