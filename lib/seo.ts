import type { Metadata } from "next";
export const SITE_URL="https://www.ivibezsolutions.com";
export const OG_IMAGE="/images/og-ivibez-solutions-maryland-property-facility-services.webp";
export const AREAS=["Maryland","Washington, D.C.","Virginia","Delaware","Pennsylvania","New Jersey"];
export function seoMetadata(o:{title:string;description:string;path:string;keywords?:string[];image?:string;imageAlt?:string}):Metadata{
 const img=o.image??OG_IMAGE, alt=o.imageAlt??"iVIbeZ Solutions LLC property, facility and government services in Maryland";
 return {title:o.title,description:o.description,keywords:o.keywords,alternates:{canonical:o.path},
 openGraph:{type:"website",siteName:"iVIbeZ Solutions LLC",locale:"en_US",title:`${o.title} | iVIbeZ Solutions LLC`,description:o.description,url:o.path,images:[{url:img,width:1200,height:630,alt}]},
 twitter:{card:"summary_large_image",title:`${o.title} | iVIbeZ Solutions LLC`,description:o.description,images:[img]},
 robots:{index:true,follow:true,googleBot:{index:true,follow:true,"max-image-preview":"large","max-snippet":-1}}};
}
export const SELLER_FAQS=[
 {q:"How do I sell my house fast in Maryland?",a:"Share your property details through our free seller intake or call 302-468-7119. We evaluate the home as-is and present a written cash offer with no obligation to accept."},
 {q:"Do you buy houses as-is in any condition?",a:"Yes. We consider inherited homes, vacant properties, rentals, and houses needing major repairs. You do not need to repair, clean, or stage before requesting an evaluation."},
 {q:"Are there commissions or hidden fees when I sell to iVIbeZ?",a:"No hidden fees. Offer terms are stated in writing before you decide, and every offer is no-obligation."},
 {q:"How quickly can we close?",a:"Timing depends on title and paperwork. Many sales can close within a few weeks after acceptance, and we can also work around a later move date."},
 {q:"Where do you buy houses?",a:"Our focus is Maryland, with property support across Washington, D.C., Virginia, Delaware, Pennsylvania, and New Jersey depending on the property."},
 {q:"What if I inherited a house or have tenants?",a:"We regularly evaluate inherited properties and rental homes with or without tenants. Tell us the situation and we will outline practical next steps."}];
export function faqJsonLd(faqs:{q:string;a:string}[]){return {"@context":"https://schema.org","@type":"FAQPage",mainEntity:faqs.map(f=>({"@type":"Question",name:f.q,acceptedAnswer:{"@type":"Answer",text:f.a}}))}}
export function breadcrumbJsonLd(name:string,path:string){return {"@context":"https://schema.org","@type":"BreadcrumbList",itemListElement:[{"@type":"ListItem",position:1,name:"Home",item:`${SITE_URL}/`},{"@type":"ListItem",position:2,name,item:`${SITE_URL}${path}`}]}}
export function serviceJsonLd(name:string,description:string,path:string){return {"@context":"https://schema.org","@type":"Service",name,description,url:`${SITE_URL}${path}`,provider:{"@id":`${SITE_URL}/#organization`},areaServed:AREAS.map(a=>({"@type":"AdministrativeArea",name:a}))}}
