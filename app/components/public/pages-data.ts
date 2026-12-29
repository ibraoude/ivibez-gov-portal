// Public page content. Canonical routes only; legacy duplicates redirect (next.config.ts). No invented stats, testimonials,
// or certifications; licensed trades are provided through partners only.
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
      { heading: "Company snapshot", bullets: ["SAM.gov Registered", "UEI: FBS8CKY5EDS5 · CAGE: 19VS8", "Based in Maryland", "Army Reserve–owned", "OSHA 30–trained leadership"] },
    ], cta: { label: "Download Capability Statement", href: "/capability-statement.pdf" } },
  seller: { slug: "seller", title: "Sell Your House Fast in Maryland", eyebrow: "Sell Your House Fast in Maryland", heading: "Sell your house fast in Maryland — cash offer, as-is.",
    intro: "Need to sell your Maryland house quickly? iVIbeZ buys homes as-is for cash — no repairs, no cleaning, no commissions, and no obligation to accept our offer.",
    sections: [
      { heading: "Situations we help with", bullets: ["Inherited properties", "Homes needing major repairs", "Financial hardship or foreclosure pressure", "Downsizing", "Rental properties, with or without tenants", "As-is sales"] },
      { heading: "How it works", bullets: ["1. Contact us — form or free virtual consultation", "2. Property evaluation", "3. Cash offer — review it with no obligation", "4. Close on your timeline"] },
      { heading: "Sell your house as-is — no repairs needed", body: "Inherited house, vacant home, rental property, foreclosure pressure, major repairs, downsizing, or relocation: request a free evaluation and compare a cash, as-is sale with listing. You never have to repair, clean, or stage the home first." },
      { heading: "Areas we serve", body: "Maryland is our home base, with property support across Washington, D.C., Virginia, Delaware, Pennsylvania, and New Jersey depending on the property. Call 302-468-7119 or email Contact@ivibezsolutions.com." },
      { heading: "Seller questions, answered", bullets: ["How fast? Evaluation first, then a written offer — often within a few days.", "Fees? No hidden fees or commissions; terms are stated up front.", "Obligation? None. Review the offer and decide.", "Condition? Any condition, including tenant-occupied and inherited homes."] },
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
    ], cta: { label: "Ask a Question", href: "/contact" } },
  "referral-form": { slug: "referral-form", title: "Refer a Seller — Earn $500", eyebrow: "Referrals", heading: "Refer a seller, earn $500 at closing.",
    intro: "Know someone who needs to sell? Send their details (with their permission) and earn $500 when their deal closes.",
    sections: [
      { heading: "How it works", bullets: ["1. Submit the referral", "2. We contact the seller and evaluate", "3. You earn $500 when the deal closes"] },
      { heading: "Referral terms", body: "The $500 referral reward is paid only when a referred property deal closes and funds, subject to our referral terms at /referral-terms — including eligibility, one reward per property, and no guarantee that any property will be purchased." },
    ], cta: { label: "Read the Referral Terms", href: "/referral-terms" },
    form: { subject: "Seller referral", fields: [
      { name: "yourname", label: "Your name", required: true }, { name: "youremail", label: "Your email", type: "email", required: true },
      { name: "sellername", label: "Seller name", required: true }, { name: "sellerphone", label: "Seller phone", type: "tel" },
      { name: "property", label: "Property address" }, { name: "notes", label: "Notes", textarea: true } ] } },
  "referral-terms": { slug: "referral-terms", title: "Referral Terms — $500 Seller Referral", eyebrow: "Referrals", heading: "Seller referral terms.",
    intro: "Last updated December 29, 2026. These terms apply to the $500 seller referral reward offered by iVIbeZ Solutions LLC. Questions: Contact@ivibezsolutions.com or 302-468-7119.",
    sections: [
      { heading: "The reward", body: "If you refer a property seller to iVIbeZ Solutions LLC through our referral form (or another method we confirm in writing) and we purchase that property, you will receive a one-time referral reward of $500 for that property, subject to these terms." },
      { heading: "When it is paid", body: "The reward is earned only when the deal closes — that is, when the purchase is completed and funded. It is paid after closing and funding, not when a referral is submitted, an offer is made, or a contract is signed. If a transaction does not close for any reason, no reward is due." },
      { heading: "Eligibility", bullets: [
        "You must be 18 or older and provide accurate contact information so we can reach you about the referral and payment.",
        "Submit the referral before we are already in contact with the seller about that property. If the seller or property is already known to us, or was referred earlier by someone else, the earlier referral takes priority and no second reward is due.",
        "Only refer people who have given you permission to share their contact details, or whose details you are otherwise lawfully entitled to share.",
        "You may not refer yourself, a property you own or have a financial interest in, or a transaction in which you are already being paid a commission or fee for the same introduction, unless we agree otherwise in writing before closing.",
        "Employees, contractors, and others acting on behalf of iVIbeZ in the transaction are not eligible for a referral reward on that transaction unless we agree otherwise in writing.",
        "Licensed real estate professionals must comply with their licensing, brokerage, and disclosure obligations; it is your responsibility to confirm a referral reward is permitted for you.",
      ] },
      { heading: "One reward per property; no combining", body: "Only one $500 referral reward is paid per property, regardless of how many people refer the same seller or property. The referral reward cannot be combined with any other referral reward, commission, discount, or promotional offer for the same property unless we agree otherwise in writing." },
      { heading: "Verification", body: "We may verify the referral, the seller's identity, property ownership, closing and funding records, and your eligibility before paying. We may ask for identification and payment or tax information needed to issue payment lawfully. If we cannot verify eligibility or reach you using the contact details provided, payment may be delayed or forfeited after reasonable efforts to contact you." },
      { heading: "Taxes", body: "You are responsible for any taxes on a referral reward you receive. We may request a completed tax form (such as Form W-9) before payment and may report the payment as required by law." },
      { heading: "No guarantee", body: "Submitting a referral does not guarantee that we will contact the seller, make an offer, agree a price, or purchase any property. Every offer is no-obligation for the seller, and a seller may decline or sell to someone else, in which case no reward is due." },
      { heading: "Changes and disputes", body: "We may update or end this referral offer at any time for referrals submitted after the change; referrals already submitted are governed by the terms in effect when they were submitted. Our records of referral order, prior contact, closing, and funding will be used to resolve questions about eligibility. Contact Contact@ivibezsolutions.com with any question about a referral." },
    ], cta: { label: "Refer a Seller", href: "/referral-form" } },
  "seller-lead-sheet": { slug: "seller-lead-sheet", title: "Seller Lead Sheet", eyebrow: "Seller Intake", heading: "Tell us about the property.",
    intro: "Complete the intake below so we can evaluate quickly and prepare an offer.",
    sections: [{ heading: "What we ask", bullets: ["Seller and contact details", "Property details and condition", "Mortgage, liens, and amounts owed (if any)", "Asking price and motivation"] }],
    form: { subject: "Seller lead sheet", fields: [...sellerFields,
      { name: "mortgage", label: "Mortgage / liens / back taxes" }, { name: "price", label: "Asking price" }, { name: "motivation", label: "Reason for selling", textarea: true } ] } },
  "pi-information-request-self": { slug: "pi-information-request-self", title: "Privacy Information Request", eyebrow: "Privacy Rights", heading: "Request your personal information.",
    intro: "Use this form to request access to, correction of, or deletion of your personal information, as described in our Privacy page.",
    sections: [{ heading: "Other ways to reach us", body: "Email Contact@ivibezsolutions.com. We may verify your identity before fulfilling a request." }],
    form: { subject: "Privacy information request", fields: [
      { name: "name", label: "Full name", required: true }, { name: "email", label: "Email", type: "email", required: true },
      { name: "request", label: "Request type (access / correction / deletion / other)", required: true },
      { name: "details", label: "Details", textarea: true } ] } },
  "terms-of-use": { slug: "terms-of-use", title: "Terms of Use", eyebrow: "Legal", heading: "Terms of use.",
    intro: "Last updated December 28, 2026. The terms that apply when you use this website, the iVIbeZ Company Portal, or hire iVIbeZ Solutions LLC. Questions: Contact@ivibezsolutions.com.",
    sections: [
      { heading: "Agreement and scope", body: "These terms apply to your use of ivibezsolutions.com, the iVIbeZ Company Portal (client, contractor, and employee access), and services provided by iVIbeZ Solutions LLC across property, facility, professional, technology, and government contracting service lines in Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey. By submitting a request, creating an account, approving a proposal or quote, or using the portal, you agree to these terms. If a signed written agreement — including a government contract, task order, or subcontract — covers specific work, that agreement controls where it conflicts with these terms." },
      { heading: "Our services", bullets: [
        "iVIbeZ Solutions LLC is SAM.gov registered (UEI FBS8CKY5EDS5, CAGE 19VS8) and may serve as prime contractor, managing contract administration, scheduling, quality assurance, and reporting, with qualified subcontractor partners performing on-site work.",
        "Licensed or certified trades are provided through appropriately licensed partners where required. Nothing on this website claims a license or certification iVIbeZ does not hold.",
        "Website content is general information about our services. It is not legal, financial, tax, or investment advice, and it is not a binding offer, quote, or guarantee of availability, pricing, or award.",
        "Property purchase inquiries and any offer to buy a property are non-binding until a written purchase agreement is signed by both parties. You are never obligated to accept an offer.",
      ] },
      { heading: "Requests, proposals, and quotes", bullets: [
        "Submitting a service request, seller lead sheet, or contact form does not create a contract. Work begins only after scope, price, and schedule are agreed in writing.",
        "A quote or proposal is an offer for the scope described in it and is valid until the date shown. After that date, pricing and availability may change.",
        "Quotes are based on information available when prepared — property condition, access, volume, site requirements, and documents provided. If actual scope differs materially, we will tell you before doing extra work and agree any price change in writing.",
        "Approving a quote or proposal through the portal or by signed document is your acceptance of that scope and these terms, subject to any controlling signed agreement.",
      ] },
      { heading: "Scheduling, access, and cancellation", bullets: [
        "Scheduled dates and arrival windows are estimates. Weather, site conditions, facility hours, government direction, and events beyond our reasonable control can shift timing; we will communicate changes as early as we can.",
        "You agree to provide safe, lawful access at the scheduled time, including gate codes, parking, building approvals, and identification of items, areas, or systems that must not be moved, removed, altered, or accessed.",
        "If you need to cancel or reschedule, tell us as early as possible. Repeated late cancellations, or a crew or contractor turned away because access was unavailable, may result in a disclosed rescheduling or trip fee reflecting costs already incurred.",
        "We may decline or stop work that is unsafe, unlawful, or outside the agreed scope — for example, undisclosed hazardous materials — and will explain why and discuss options.",
      ] },
      { heading: "Payment", bullets: [
        "Payment terms are shown on the quote, proposal, invoice, or signed agreement. Government invoices are submitted and paid under the applicable contract terms.",
        "Invoices are payable by the due date shown. Overdue commercial balances may incur a late fee of 1.5% per month (or the maximum allowed by law, if lower) and we may pause further scheduling until the account is current, except where a signed agreement or law provides otherwise.",
        "Taxes shown on a quote or invoice are calculated as stated there; if a taxing authority later assesses additional tax on the work, we may invoice the difference.",
        "Refunds, where due — for example, a deposit for work we do not perform or a duplicate payment — are returned to the original payment method where possible.",
      ] },
      { heading: "Using the Company Portal", bullets: [
        "Keep your sign-in credentials confidential; activity under your account is treated as yours. Tell us promptly at Contact@ivibezsolutions.com if you believe your account has been compromised.",
        "Provide accurate information in requests, applications, and account details, and keep it up to date. You must be 18 or older to create an account or submit forms.",
        "Do not misuse the portal: no attempting to access another client, contractor, employee, or organization's records; no probing or disrupting the platform; no uploading unlawful content.",
        "Contractor and employee access is provided under separate agreements and may be suspended or ended when the working relationship ends or these terms are breached. Only iVIbeZ administrators create organizations in the portal; organization owners may invite their own team members.",
      ] },
      { heading: "Intellectual property", body: "Website content, branding, logos, capability materials, and portal software belong to iVIbeZ Solutions LLC or its licensors unless otherwise noted. You may not copy, reproduce, or redistribute them for commercial purposes without written permission, except that government evaluators and clients may use our capability statement and proposal materials for evaluation of iVIbeZ." },
      { heading: "Responsibilities and liability limits", bullets: [
        "We will perform agreed work in a professional, workmanlike manner consistent with the agreed scope. If something about completed work is not right, contact us promptly — ideally within 14 days of completion — and we will inspect and, where the issue is ours, put it right or agree another remedy.",
        "Nothing in these terms limits liability that cannot be limited by law, including liability for personal injury caused by negligence or for fraud.",
        "Subject to the paragraph above and any controlling signed agreement, our total liability arising from a specific engagement is limited to the amount you paid us for that engagement, and neither party is liable for indirect or consequential losses except where the law does not allow that exclusion.",
        "We are not responsible for pre-existing damage or conditions, undisclosed hazards, or delays caused by events beyond our reasonable control.",
        "The website and portal are provided as-is and as-available. We work to keep them accurate and available but do not guarantee uninterrupted or error-free operation.",
      ] },
      { heading: "Privacy", body: "Our Privacy Policy explains what information we collect and how we use it, including service requests, seller intake information, portal records, and communications. See the Privacy page on this website." },
      { heading: "Changes, governing law, and contact", body: "We may update these terms from time to time; the version in effect for an engagement is the version posted when you approved the quote, proposal, or agreement for that engagement. These terms are governed by the laws of the State of Maryland, without regard to conflict-of-laws rules, and disputes will be brought in the state or federal courts located in Maryland unless another forum is required by law or a controlling signed agreement. If any part of these terms is held unenforceable, the rest remains in effect. Questions: iVIbeZ Solutions LLC, Contact@ivibezsolutions.com." },
    ] },
  privacy: { slug: "privacy", title: "Privacy Policy", eyebrow: "Legal", heading: "Privacy policy.",
    intro: "Last updated December 28, 2026. How iVIbeZ Solutions LLC collects, uses, shares, and protects your information across this website, the Company Portal, and our services. Questions: Contact@ivibezsolutions.com.",
    sections: [
      { heading: "Who we are", body: "iVIbeZ Solutions LLC is a Maryland-based services company serving Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey across property, facility, professional, technology, and government contracting service lines. This policy covers our public website, the iVIbeZ Company Portal (client, contractor, and employee access), and information we collect while responding to requests, evaluating properties and requirements, preparing proposals, and performing work." },
      { heading: "Information we collect", bullets: [
        "Account and contact details — name, email, phone, company or agency, and organization when you create an account, request a service, contact us, apply as a contractor, or join a team.",
        "Service and property details — property addresses, condition and mortgage or lien information you choose to share on seller intake forms, service requests, government entity and solicitation details, access instructions, schedules, and messages you send us.",
        "Contract and work records — proposals, contracts, invoices, payment status, documents, photos, and completion or quality-assurance records tied to an engagement.",
        "Contractor and employee records — business and contact details, documents you upload such as licenses, insurance certificates, or tax forms, timesheets, expenses, and pay or payout records.",
        "Payment information — if you pay by card through a payment processor, your full card number is entered with that processor and is never stored on our servers. We keep invoice and payment amounts, status, method, and processor references needed to run your account.",
        "Technical information — basic information your browser sends when you visit, and the sign-in session cookies needed to keep you logged in. We do not sell personal information and do not use it for third-party advertising.",
      ] },
      { heading: "How we use your information", bullets: [
        "To respond to service requests, seller inquiries, and messages; evaluate properties and requirements; and prepare proposals and quotes.",
        "To operate your Company Portal account — showing your requests, contracts, documents, invoices, and messages.",
        "To schedule, manage, and document work, including quality assurance and reporting to clients and government customers as required by contract.",
        "To send transactional emails you would expect: request confirmations, proposal and invoice notices, scheduling updates, and account notices.",
        "To pay contractors and employees, keep tax and accounting records, and meet legal and government-contract obligations.",
        "To protect the platform — audit logs of key account actions, and preventing fraud or misuse.",
      ] },
      { heading: "Who we share it with", bullets: [
        "Service providers that run our platform — database, authentication, and private file storage; email delivery for transactional notices; and payment processing where applicable — only as needed for them to do their job, under their own privacy policies.",
        "Subcontractor partners and assigned contractors see the job details they need to perform work, such as address, schedule, and scope. Internal pricing, costs, and pay records are limited to authorized administrators.",
        "Government customers and evaluators receive proposal, contract, and performance information as required by a solicitation or contract.",
        "We may disclose information when required by law, to enforce our agreements, or to protect the safety of clients, workers, or the public. We do not sell your personal information.",
      ] },
      { heading: "How we protect it", body: "Access to portal data is role-based: clients see only their own records, contractors and employees see only their assigned work, organization members see only their organization, and internal financial records are limited to company administrators. Uploaded documents are kept in private storage and shared through controlled access rather than public links. No system is perfectly secure, so tell us promptly at Contact@ivibezsolutions.com if you believe your account has been compromised." },
      { heading: "How long we keep it", body: "We keep account, request, contract, invoice, and payment records while your account or engagement is active and afterward as needed for tax, accounting, warranty, government-contract, and legal purposes. When information is no longer needed for those purposes, we delete or de-identify it. You may ask us to delete your account information at any time; some records must be retained where the law or a contract requires it." },
      { heading: "Your choices and rights", bullets: [
        "Access and update your account details in the Company Portal, or contact us and we will help.",
        "Ask for a copy of the personal information we hold about you, or ask us to correct or delete it, subject to the retention needs above. Use our Privacy Information Request form or email Contact@ivibezsolutions.com; we will verify your identity before acting.",
        "Opt out of non-essential emails at any time. Transactional emails about requests, contracts, and invoices continue while you have an active account or open engagement.",
        "Where required by applicable law, we honor browser privacy signals such as Global Privacy Control.",
      ] },
      { heading: "Children", body: "Our services and portals are intended for adults and businesses. We do not knowingly collect personal information from children under 13." },
      { heading: "Changes to this policy", body: "If we make material changes, we will update the date above and, where appropriate, notify account holders by email or through the portal. Continued use of our services after a change takes effect means you accept the updated policy. Questions: iVIbeZ Solutions LLC, Contact@ivibezsolutions.com." },
    ], cta: { label: "Privacy Information Request", href: "/pi-information-request-self" } },
  reviews: { slug: "reviews", title: "Reviews & Referrals", eyebrow: "Reviews", heading: "Reviews and referrals.",
    intro: "We are building our public review presence. Worked with iVIbeZ? We would appreciate your feedback — and if you refer a seller whose deal closes, you earn $500.",
    sections: [
      { heading: "Refer a seller", body: "Earn $500 when a referred seller's deal closes and funds, subject to the referral terms at /referral-terms." },
      { heading: "Share feedback", body: "Tell us how we did so we can keep improving." },
    ], cta: { label: "Refer a Seller", href: "/referral-form" } },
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
    ], cta: { label: "Contact Us", href: "/contact" } },
  "facility-solutions": { slug: "facility-solutions", title: "Facility Solutions", eyebrow: "Facilities", heading: "Facility solutions for government and commercial sites.",
    intro: "Janitorial, deep cleaning, specialty building services, environmental and waste support, supplies, and site support with quality assurance — under our SAM.gov-registered NAICS codes.",
    sections: [
      { heading: "Services", bullets: ["Janitorial and deep cleaning (NAICS 561720)", "Facilities support (NAICS 561210, primary)", "Specialty building services (NAICS 561790)", "Paper and janitorial supplies (NAICS 424130)", "Support services including secure data destruction coordination (NAICS 561990)", "Solid waste collection support (NAICS 562111)", "Other waste collection support (NAICS 562119)", "Landscaping services (NAICS 561730)", "Commercial and institutional building construction support through licensed partners (NAICS 236220)"] },
      { heading: "Who we serve", bullets: ["Government facilities", "Commercial offices", "Schools", "Retail and industrial sites", "Prime contractors needing a managed partner"] },
      { heading: "Our process", bullets: ["Assess", "Plan and schedule", "Deliver", "Inspect", "Follow up"] },
    ], cta: { label: "Government Contracting & NAICS", href: "/government-contracting" } },
  "naics-424130": naics("naics-424130", "424130", "Industrial and Personal Service Paper Merchant Wholesalers",
    "Copier paper, tissue, towels, wipers, liners, and janitorial consumables — sourced and delivered to keep facilities stocked.",
    ["Copier and office paper", "Tissue, towel, and wiper products", "Can liners and facility consumables", "Scheduled replenishment and vendor-managed inventory coordination"]),

  "naics-562111": naics("naics-562111", "562111", "Solid Waste Collection",
    "Solid waste collection support for facilities and sites, coordinated through qualified hauling partners.",
    ["Roll-off and compactor service coordination", "Construction and demolition debris support", "Scheduled collection programs", "Waste segregation support through licensed partners"]),
  "naics-561790": naics("naics-561790", "561790", "Other Services to Buildings and Dwellings",
    "Specialty building services beyond routine janitorial — coordinated and quality-checked by iVIbeZ.",
    ["Window cleaning", "Pressure washing", "Gutter cleaning", "HVAC filter service coordination", "Pest control through licensed partners"]),

  "naics-561720": naics("naics-561720", "561720", "Janitorial Services",
    "Routine and periodic janitorial services for offices and facilities, scheduled around your operations.",
    ["Routine office and facility cleaning", "Restroom servicing", "Floor and carpet care", "Disinfection services", "Day porter support"]),

  "naics-561210": naics("naics-561210", "561210", "Facilities Support Services",
    "Day-to-day facilities support and operations assistance — one accountable prime managing scheduling, QA, and reporting.",
    ["Facility operations support", "Site support staffing coordination", "Work-order coordination", "Quality assurance inspections and reporting"]),


  "naics-561990": naics("naics-561990", "561990", "All Other Support Services",
    "Support services including secure data destruction coordination through qualified partners, with chain-of-custody documentation and iVIbeZ contract management.",
    ["Secure data destruction coordination through qualified partners", "Chain-of-custody documentation coordination", "IT asset disposition support coordination", "Program and administrative support services"]),
  "naics-236220": naics("naics-236220", "236220", "Commercial and Institutional Building Construction",
    "Commercial and institutional building construction support, managed by iVIbeZ as prime with appropriately licensed construction partners performing on-site work.",
    ["Building renovation and fit-out coordination through licensed partners", "Facility repair and improvement project coordination", "Site preparation and construction support coordination", "Scheduling, quality assurance, and reporting by iVIbeZ"]),
  "naics-531390": naics("naics-531390", "531390", "Other Activities Related to Real Estate",
    "Real estate support activities for government and private clients — property coordination, documentation, and transaction support.",
    ["Property acquisition and disposition support", "Real estate documentation and coordination", "Property condition and readiness coordination", "Seller, realtor, and investor transaction support"]),
  "naics-561730": naics("naics-561730", "561730", "Landscaping Services",
    "Landscaping and grounds maintenance services for government and commercial sites, scheduled and quality-checked by iVIbeZ.",
    ["Grounds maintenance and mowing coordination", "Planting, mulching, and seasonal clean-up coordination", "Tree and shrub care through qualified partners", "Irrigation and exterior grounds support coordination"]),
  "naics-562119": naics("naics-562119", "562119", "Other Waste Collection",
    "Other waste collection support for facilities and sites, coordinated through qualified hauling partners.",
    ["Specialty and bulk waste collection coordination", "Construction and renovation debris support", "Scheduled collection programs", "Waste segregation support through licensed partners"]),
};

export const PAGE_SLUGS = Object.keys(PAGES);
