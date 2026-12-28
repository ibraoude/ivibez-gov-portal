// Content migrated from iVIbeZ Squarespace site (34 sitemap URLs), cleaned:
// no veteran-owned / Licensed & Certified / NAICS Certified claims, no
// invented stats or certifications; licensed trades via partners only.
import type { LeadField } from "./LeadForm";

export type PublicPageData = {
  slug: string; title: string; eyebrow: string; heading: string; intro: string;
  sections: { heading: string; body?: string; bullets?: string[] }[];
  form?: { subject: string; fields: LeadField[] };
  cta?: { label: string; href: string };
};

const contactFields: LeadField[] = [
  { name: "name", label: "Your name", required: true },
  { name: "email", label: "Your email", type: "email", required: true },
  { name: "phone", label: "Phone", type: "tel" },
  { name: "message", label: "Message", required: true, textarea: true },
];
const sellerFields: LeadField[] = [
  { name: "name", label: "Seller name", required: true },
  { name: "email", label: "Email", type: "email", required: true },
  { name: "phone", label: "Phone", type: "tel" },
  { name: "property", label: "Property address", required: true },
  { name: "condition", label: "Property condition / situation", textarea: true },
  { name: "timeline", label: "Desired timeline" },
];

function naics(slug: string, code: string, title: string, intro: string, bullets: string[]): PublicPageData {
  return {
    slug, title: `NAICS ${code} — ${title}`, eyebrow: `NAICS ${code}`,
    heading: title, intro,
    sections: [
      { heading: "What we provide", bullets },
      { heading: "How we deliver", body: "iVIbeZ Solutions LLC is SAM.gov registered (UEI FBS8CKY5EDS5, CAGE 19VS8) and serves as prime contractor — managing the contract, scheduling, quality assurance, and reporting — with qualified subcontractor partners performing on-site work. Licensed or certified trades are provided through appropriately licensed partners." },
      { heading: "Next step", body: "Share your requirement, site location, and timeline and we will respond with next steps." },
    ],
    cta: { label: "Contact iVIbeZ", href: "/contact-us-gov" },
  };
}

export const PAGES: Record<string, PublicPageData> = {
  about: { slug: "about", title: "About Us", eyebrow: "About iVIbeZ", heading: "Your trusted partner in property, facility, and government services.",
    intro: "iVIbeZ Solutions LLC serves government and private clients across Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey — property solutions, facility services, professional and data services, and government contracting under one accountable team.",
    sections: [
      { heading: "Our mission", body: "Deliver dependable, well-managed services with clear communication from first contact through completion." },
      { heading: "Core values", bullets: ["Integrity", "Excellence", "Customer commitment", "Reliability", "Innovation", "Community impact"] },
      { heading: "Company snapshot", bullets: ["SAM.gov Registered", "UEI: FBS8CKY5EDS5 · CAGE: 19VS8", "Based in Glen Burnie, Maryland", "OSHA 30–trained leadership"] },
    ], cta: { label: "Download Capability Statement", href: "/capability-statement.pdf" } },
  "contact-us": { slug: "contact-us", title: "Contact Us", eyebrow: "Contact", heading: "Let's talk about your property or project.",
    intro: "Reach out for a consultation — selling a property, partnering as a realtor or investor, or a facility requirement.",
    sections: [{ heading: "Scheduling", body: "Prefer a call? Send the form and tell us a good time, or call 302-468-7119, Monday–Friday 8 AM–6 PM EST." }],
    form: { subject: "iVIbeZ contact inquiry", fields: contactFields } },
  seller: { slug: "seller", title: "Sell Your Property", eyebrow: "For Sellers", heading: "Sell your home quickly, in any condition.",
    intro: "We buy properties as-is with cash offers — no repairs, no cleaning, and no obligation to accept.",
    sections: [
      { heading: "Situations we help with", bullets: ["Inherited properties", "Homes needing major repairs", "Financial hardship or foreclosure pressure", "Downsizing", "Rental properties, with or without tenants", "As-is sales"] },
      { heading: "How it works", bullets: ["1. Contact us — form or free virtual consultation", "2. Property evaluation", "3. Cash offer — review it with no obligation"] },
    ], form: { subject: "Property sale inquiry", fields: sellerFields } },
  realtors: { slug: "realtors", title: "For Realtors", eyebrow: "Partner With Us", heading: "A reliable partner for your listings and buyers.",
    intro: "We work with realtors on off-market opportunities and properties that need a fast, as-is solution for their clients.",
    sections: [
      { heading: "How we collaborate", bullets: ["Priority access to off-market opportunities", "Flexible collaboration structures", "Timely updates through closing"] },
      { heading: "Next steps", bullets: ["1. Reach out", "2. Explore opportunities together", "3. Close faster for your clients"] },
    ], form: { subject: "Realtor partnership inquiry", fields: contactFields } },
  investors: { slug: "investors", title: "For Investors", eyebrow: "Invest With Us", heading: "Property investment opportunities, managed with discipline.",
    intro: "We source and manage property opportunities — portfolio, flip, rent, and hold strategies — and partner with investors who share our standards.",
    sections: [
      { heading: "How it works", bullets: ["1. Share your goals", "2. Explore matched opportunities", "3. Secure your investment with clear documentation"] },
      { heading: "Important note", body: "All investments carry risk. Returns are not guaranteed, and past performance does not predict future results. Review any opportunity's documentation carefully before investing." },
    ], form: { subject: "Investor inquiry", fields: contactFields } },
  appointments: { slug: "appointments", title: "Book an Appointment", eyebrow: "Appointments", heading: "Book a consultation.",
    intro: "Request a consultation about selling a property, partnering, or a facility/government requirement. Tell us what you need and a good time — we will confirm.",
    sections: [{ heading: "Referral reminder", body: "Refer a seller and earn $500 when their deal closes. See our referral form." }],
    form: { subject: "Appointment request", fields: [...contactFields.slice(0, 3), { name: "topic", label: "Appointment topic" }, { name: "time", label: "Preferred date/time" }, contactFields[3]] } },
  faq: { slug: "faq", title: "Frequently Asked Questions", eyebrow: "FAQ", heading: "Frequently asked questions.",
    intro: "Common questions about selling, partnering, and working with iVIbeZ.",
    sections: [
      { heading: "Are there hidden fees?", body: "No hidden fees. Terms are stated up front before you decide." },
      { heading: "What condition must my property be in?", body: "Any condition — we buy as-is, including properties needing major repairs." },
      { heading: "How fast will I get an offer?", body: "Typically within a few days of evaluation, depending on the property." },
      { heading: "Where do you buy?", body: "Maryland and neighboring states, generally within a six-hour drive." },
      { heading: "I'm a realtor — can we work together?", body: "Yes. See our Realtors page for partnership options." },
      { heading: "How does investing work?", body: "Share your goals and we will discuss matched opportunities. Investments carry risk and returns are not guaranteed." },
      { heading: "Is my information private?", body: "Yes — see our Privacy page for how information is handled." },
      { heading: "Am I obligated to accept an offer?", body: "No. Every offer is no-obligation." },
      { heading: "How soon can we close?", body: "Often within a few weeks after acceptance, depending on title and paperwork." },
    ], cta: { label: "Ask a Question", href: "/contact-us" } },
  "referral-form": { slug: "referral-form", title: "Refer a Seller — Earn $500", eyebrow: "Referrals", heading: "Refer a seller, earn $500 at closing.",
    intro: "Know someone who needs to sell? Send their details (with their permission) and earn $500 when their deal closes.",
    sections: [{ heading: "How it works", bullets: ["1. Submit the referral", "2. We contact the seller and evaluate", "3. You earn $500 when the deal closes"] }],
    form: { subject: "Seller referral", fields: [
      { name: "yourname", label: "Your name", required: true }, { name: "youremail", label: "Your email", type: "email", required: true },
      { name: "sellername", label: "Seller name", required: true }, { name: "sellerphone", label: "Seller phone", type: "tel" },
      { name: "property", label: "Property address" }, { name: "notes", label: "Notes", textarea: true } ] } },
  "seller-lead-sheet": { slug: "seller-lead-sheet", title: "Seller Lead Sheet", eyebrow: "Seller Intake", heading: "Tell us about the property.",
    intro: "Complete the intake below so we can evaluate quickly and prepare an offer.",
    sections: [{ heading: "What we ask", bullets: ["Seller and contact details", "Property details and condition", "Mortgage, liens, and amounts owed (if any)", "Asking price and motivation"] }],
    form: { subject: "Seller lead sheet", fields: [...sellerFields,
      { name: "mortgage", label: "Mortgage / liens / back taxes" }, { name: "price", label: "Asking price" }, { name: "motivation", label: "Reason for selling", textarea: true } ] } },
  "pi-information-request-self": { slug: "pi-information-request-self", title: "Privacy Information Request", eyebrow: "Privacy Rights", heading: "Request your personal information.",
    intro: "Use this form to request access to, correction of, or deletion of your personal information, as described in our Privacy page.",
    sections: [{ heading: "Other ways to reach us", body: "Email Privacy@ivibezsolutions.com. We may verify your identity before fulfilling a request." }],
    form: { subject: "Privacy information request", fields: [
      { name: "name", label: "Full name", required: true }, { name: "email", label: "Email", type: "email", required: true },
      { name: "request", label: "Request type (access / correction / deletion / other)", required: true },
      { name: "details", label: "Details", textarea: true } ] } },
  "terms-of-use": { slug: "terms-of-use", title: "Terms of Use", eyebrow: "Legal", heading: "Terms of use.",
    intro: "By using this website you agree to these terms. Questions: Terms@ivibezsolutions.com.",
    sections: [
      { heading: "Services", body: "iVIbeZ Solutions LLC provides property, facility, professional, and government contracting services. Website content is general information, not legal, financial, or investment advice." },
      { heading: "Eligibility", body: "You must be 18 or older to submit forms or enter agreements through this site." },
      { heading: "Intellectual property", body: "Site content, branding, and materials belong to iVIbeZ Solutions LLC unless otherwise noted." },
      { heading: "Disclaimer and liability", body: "The site is provided as-is. To the extent permitted by law, iVIbeZ is not liable for indirect or consequential damages arising from site use." },
      { heading: "Changes", body: "We may update these terms; continued use after changes means you accept the updated terms. If any provision is unenforceable, the rest remains in effect." },
    ] },
  privacy: { slug: "privacy", title: "Privacy", eyebrow: "Legal", heading: "Privacy notice.",
    intro: "Effective December 1, 2024. Questions: Privacy@ivibezsolutions.com · 221 W 9th St, Wilmington, DE 19801.",
    sections: [
      { heading: "What we collect", body: "Profile and contact details, property and mortgage/financial information you provide, usage and cookie data, social-login data if you use it, and broker marketing data where applicable. Sensitive personal information is collected only with consent." },
      { heading: "How we use it", body: "To evaluate properties and requirements, communicate with you, provide services, and meet legal obligations. We do not sell personal information." },
      { heading: "Your rights", body: "You may request access, correction, erasure, or portability of your information, and we honor Global Privacy Control signals where required. Use our Privacy Information Request form or email Privacy@ivibezsolutions.com." },
    ], cta: { label: "Privacy Information Request", href: "/pi-information-request-self" } },
  reviews: { slug: "reviews", title: "Reviews & Referrals", eyebrow: "Reviews", heading: "Reviews and referrals.",
    intro: "We are building our public review presence. Worked with iVIbeZ? We would appreciate your feedback — and if you refer a seller whose deal closes, you earn $500.",
    sections: [
      { heading: "Refer a seller", body: "Earn $500 when a referred seller's deal closes." },
      { heading: "Share feedback", body: "Tell us how we did so we can keep improving." },
    ], cta: { label: "Refer a Seller", href: "/referral-form" } },
  "gov-home": { slug: "gov-home", title: "Government Services", eyebrow: "Government", heading: "Government services, managed with accountability.",
    intro: "SAM.gov registered prime contractor for facility, janitorial, environmental, supply, and professional services across MD, DE, VA, DC, PA, and NJ.",
    sections: [
      { heading: "Why agencies choose iVIbeZ", bullets: ["Compliance-focused contract management", "Responsive communication and scheduling", "Scalable delivery through subcontractor partners", "Transparent reporting and QA"] },
      { heading: "Registration", bullets: ["SAM.gov Registered", "UEI: FBS8CKY5EDS5 · CAGE: 19VS8", "OSHA 30–trained leadership"] },
    ], cta: { label: "Government Contracting", href: "/government-contracting" } },
  "contact-us-gov": { slug: "contact-us-gov", title: "Contracting Inquiries", eyebrow: "Government Contact", heading: "Contracting inquiries and support.",
    intro: "Capability statement requests, UEI/CAGE verification, NAICS alignment, compliance documents, and proposal or pricing inquiries for government organizations.",
    sections: [{ heading: "Response time", body: "We aim to respond within 24–48 business hours." }],
    form: { subject: "Government contracting inquiry", fields: [
      { name: "name", label: "Your name", required: true }, { name: "agency", label: "Agency / organization", required: true },
      { name: "email", label: "Email", type: "email", required: true }, { name: "phone", label: "Phone", type: "tel" },
      { name: "message", label: "Requirement / inquiry", required: true, textarea: true } ] } },
  "real-estate-services": { slug: "real-estate-services", title: "Real Estate Services", eyebrow: "Property", heading: "Real estate services for sellers, realtors, and investors.",
    intro: "Cash offers for sellers, partnership for realtors, and managed opportunities for investors.",
    sections: [
      { heading: "Sellers", body: "Sell as-is, any condition, no obligation. $500 referral when a referred seller's deal closes." },
      { heading: "Realtors", body: "Off-market collaboration and fast as-is solutions for your clients." },
      { heading: "Investors", body: "Portfolio, flip, rent, and hold opportunities. Investments carry risk; returns are not guaranteed." },
    ], cta: { label: "Sell Your Property", href: "/seller" } },
  "property-solutions": { slug: "property-solutions", title: "Property Solutions", eyebrow: "Property", heading: "Property solutions from acquisition to management.",
    intro: "Buying and selling assistance, commercial property support, investment support, management coordination, and homeowner/seller solutions.",
    sections: [
      { heading: "What we do", bullets: ["Buying and selling assistance", "Commercial property support", "Investment support", "Property management coordination", "Homeowner and seller solutions"] },
      { heading: "Our process", bullets: ["1. Understand your goals", "2. Evaluate options", "3. Execute with clear documentation", "4. Follow up through completion"] },
    ], cta: { label: "Contact Us", href: "/contact-us" } },
  "facility-solutions": { slug: "facility-solutions", title: "Facility Solutions", eyebrow: "Facilities", heading: "Facility solutions for government and commercial sites.",
    intro: "Janitorial, deep cleaning, landscaping coordination, environmental and waste support, maintenance coordination, and site support with quality assurance.",
    sections: [
      { heading: "Services", bullets: ["Janitorial and deep cleaning", "Landscaping coordination", "Environmental and waste support", "Maintenance coordination", "Site support and QA inspections"] },
      { heading: "Who we serve", bullets: ["Government facilities", "Commercial offices", "Schools", "Retail and industrial sites", "Prime contractors needing a managed partner"] },
      { heading: "Our process", bullets: ["Assess", "Plan and schedule", "Deliver", "Inspect", "Follow up"] },
    ], cta: { label: "Facility Services & NAICS", href: "/facility-services" } },
  "facility-services": { slug: "facility-services", title: "Facility Services by NAICS", eyebrow: "NAICS Capabilities", heading: "Facility services by NAICS code.",
    intro: "Our registered NAICS capabilities. Select a code for detail. iVIbeZ is SAM.gov registered — UEI FBS8CKY5EDS5, CAGE 19VS8.",
    sections: [{ heading: "NAICS codes", bullets: [
      "424130 — Industrial and Personal Service Paper Merchant Wholesalers",
      "531390 — Other Activities Related to Real Estate",
      "561210 — Facilities Support Services",
      "561720 — Janitorial Services",
      "561730 — Landscaping Services",
      "561790 — Other Services to Buildings and Dwellings",
      "562111 — Solid Waste Collection",
      "562119 — Other Waste Collection",
      "236220 — Commercial and Institutional Building Construction",
      "562999 — All Other Miscellaneous Waste Management Services",
    ] }], cta: { label: "Government Contracting", href: "/government-contracting" } },
  "naics-424130": naics("naics-424130", "424130", "Industrial and Personal Service Paper Merchant Wholesalers",
    "Copier paper, tissue, towels, wipers, liners, and janitorial consumables — sourced and delivered to keep facilities stocked.",
    ["Copier and office paper", "Tissue, towel, and wiper products", "Can liners and facility consumables", "Scheduled replenishment and vendor-managed inventory coordination"]),
  "naics-531390": naics("naics-531390", "531390", "Other Activities Related to Real Estate",
    "Real-estate support activities: transaction and documentation coordination, vendor coordination, inspections support, and market research.",
    ["Transaction and documentation coordination", "Vendor coordination", "Property inspection support", "Market research and reporting"]),
  "naics-562111": naics("naics-562111", "562111", "Solid Waste Collection",
    "Solid waste collection support for facilities and sites, coordinated through qualified hauling partners.",
    ["Roll-off and compactor service coordination", "Construction and demolition debris support", "Scheduled collection programs", "Waste segregation support through licensed partners"]),
  "naics-561790": naics("naics-561790", "561790", "Other Services to Buildings and Dwellings",
    "Specialty building services beyond routine janitorial — coordinated and quality-checked by iVIbeZ.",
    ["Window cleaning", "Pressure washing", "Gutter cleaning", "HVAC filter service coordination", "Pest control through licensed partners"]),
  "naics-561730": naics("naics-561730", "561730", "Landscaping Services",
    "Grounds and landscaping services coordinated through qualified partners, managed to your site standards.",
    ["Mowing and grounds maintenance", "Tree and shrub care through qualified partners", "Irrigation support coordination", "Seasonal services including snow support coordination"]),
  "naics-561720": naics("naics-561720", "561720", "Janitorial Services",
    "Routine and periodic janitorial services for offices and facilities, scheduled around your operations.",
    ["Routine office and facility cleaning", "Restroom servicing", "Floor and carpet care", "Disinfection services", "Day porter support"]),
  "naics-562119": naics("naics-562119", "562119", "Other Waste Collection",
    "Specialty waste and recycling collection support, coordinated through qualified partners.",
    ["Recycling collection support", "Organics collection coordination", "Secure shredding coordination", "E-waste coordination through qualified partners"]),
  "naics-561210": naics("naics-561210", "561210", "Facilities Support Services",
    "Day-to-day facilities support and operations assistance — one accountable prime managing scheduling, QA, and reporting.",
    ["Facility operations support", "Site support staffing coordination", "Work-order coordination", "Quality assurance inspections and reporting"]),
  "naics-236220": naics("naics-236220", "236220", "Commercial and Institutional Building Construction",
    "Commercial building construction and repair coordination. Licensed trades are performed by appropriately licensed partners under iVIbeZ contract management.",
    ["Repairs and maintenance coordination", "Renovation support through licensed partners", "Site documentation and progress reporting", "Punch-list and completion coordination"]),
  "naics-562999": naics("naics-562999", "562999", "All Other Miscellaneous Waste Management Services",
    "Miscellaneous waste management support services, coordinated through qualified partners with documented quality checks.",
    ["Waste program support and coordination", "Site inspections and checklists", "Corrective-action tracking", "Subcontractor performance checks"]),
};

export const PAGE_SLUGS = Object.keys(PAGES);
