// Rich sections layered onto data-driven public pages so no page feels
// empty. Truthful copy only: no invented stats, testimonials, or certs.
export type ExtraCard = { title: string; subtitle?: string; body: string; bullets?: string[]; href?: string; linkLabel?: string };
export type PageExtras = {
  image?: { src: string; alt: string };
  cardsLabel?: string; cardsTitle?: string; cardsIntro?: string; cards?: ExtraCard[];
  processTitle?: string; process?: { title: string; body: string }[];
  chipsLabel?: string; chipsTitle?: string; chipsIntro?: string; chips?: string[];
};

const serveChips = ["Homeowners", "Sellers", "Realtors", "Investors", "Business Owners", "Commercial Clients", "Government Agencies", "Prime Contractors"];
const stdProcess = [
  { title: "Tell us the goal", body: "Share the property, site, or requirement and your timeline — online form, phone, or portal." },
  { title: "We evaluate", body: "We review the details, ask the right questions, and outline realistic options with no obligation." },
  { title: "Clear next steps", body: "You get a documented plan, scope, and pricing or offer terms stated up front." },
  { title: "Execute & follow up", body: "We manage scheduling, quality checks, and communication through completion." },
];

export const PAGE_EXTRAS: Record<string, PageExtras> = {
  realtors: {
    image: { src: "/images/property-realtors.webp", alt: "Maryland realtors collaborating with iVIbeZ Solutions on an off-market property opportunity" },
    cardsLabel: "Partner With Us", cardsTitle: "Built for realtor partnerships",
    cardsIntro: "Bring us the hard listings and the motivated sellers — we help you close with confidence.",
    cards: [
      { title: "Off-Market Opportunities", subtitle: "First look for partners", body: "Priority access to off-market properties that fit your buyers, before they reach the open market.", bullets: ["Investor-ready properties", "As-is listings", "Portfolio opportunities"] },
      { title: "Fast As-Is Solutions", subtitle: "For listings that won't move", body: "When repairs, condition, or timing block a traditional sale, we evaluate a cash, as-is path for your client.", bullets: ["No repair contingencies", "Flexible closing timelines", "No-obligation offers"] },
      { title: "Clear Communication", subtitle: "You stay in the loop", body: "Timely updates from evaluation through closing, so you can keep your client informed at every step.", bullets: ["Documented terms", "Closing coordination", "Referral respect — your client stays yours"] },
    ],
    processTitle: "How partnering works", process: stdProcess,
    chipsLabel: "Who We Serve", chipsTitle: "Supporting every side of the deal", chips: serveChips,
  },
  investors: {
    image: { src: "/images/property-investors.webp", alt: "Property investor reviewing Maryland investment opportunities and market data" },
    cardsLabel: "Invest With Us", cardsTitle: "Opportunities matched to your strategy",
    cardsIntro: "Tell us your buy box and we will surface properties and partnerships that fit — with documentation you can review.",
    cards: [
      { title: "Flip Opportunities", subtitle: "Value-add properties", body: "Distressed and as-is properties with renovation upside, evaluated with repair scope in mind.", bullets: ["As-is acquisitions", "Repair-scope awareness", "Exit-timeline planning"] },
      { title: "Rent & Hold", subtitle: "Long-term cash flow", body: "Rental-ready and tenant-occupied properties for buy-and-hold portfolios across our service area.", bullets: ["Single-family rentals", "Small multifamily", "Management coordination"] },
      { title: "Portfolio & Partnerships", subtitle: "Scale with discipline", body: "Portfolio purchases and joint opportunities, structured with clear roles and written terms.", bullets: ["Documented agreements", "Defined responsibilities", "Transparent reporting"] },
    ],
    processTitle: "How investing with iVIbeZ works", process: stdProcess,
    chipsLabel: "Who We Serve", chipsTitle: "Investors at every stage", chips: ["First-Time Investors", "Flippers", "Landlords", "Portfolio Buyers", "Wholesalers", "Commercial Clients"],
  },
  seller: {
    image: { src: "/images/property-sellers.webp", alt: "Maryland homeowner reviewing a fair cash offer to sell their house as-is" },
    cardsLabel: "For Sellers", cardsTitle: "Selling made simpler",
    cards: [
      { title: "Any Condition", subtitle: "As-is means as-is", body: "Major repairs, inherited homes, tenants in place — you do not need to fix, clean, or stage anything.", bullets: ["No repairs or cleaning", "Leave unwanted items", "Tenant situations welcome"] },
      { title: "Your Timeline", subtitle: "Close when it suits you", body: "Need speed or need time? We work around your move, your paperwork, and your next home.", bullets: ["Flexible closing dates", "Clear written offer", "No obligation to accept"] },
      { title: "No Hidden Fees", subtitle: "Terms up front", body: "The offer you review is the offer on paper — no surprise commissions or last-minute deductions.", bullets: ["$500 referral reward", "Confidential evaluation", "Local Maryland team"] },
    ],
    processTitle: "From first call to closing", process: stdProcess,
    chipsLabel: "Situations", chipsTitle: "We help with", chips: ["Inherited Property", "Major Repairs", "Foreclosure Pressure", "Downsizing", "Rental Properties", "Relocation", "Divorce", "Vacant Homes"],
  },
  "facility-solutions": {
    image: { src: "/images/facility-team.webp", alt: "iVIbeZ facility services team providing janitorial cleaning in a modern Maryland commercial office" },
    cardsLabel: "Our Services", cardsTitle: "Facility solutions designed around your site",
    cardsIntro: "One accountable prime managing scheduling, quality assurance, and reporting — qualified partners performing on site.",
    cards: [
      { title: "Janitorial & Custodial", subtitle: "Routine and periodic", body: "Scheduled cleaning around your operations, with inspections that keep standards visible.", bullets: ["Office & facility cleaning", "Restroom servicing", "Floor & carpet care"], href: "/naics-561720", linkLabel: "NAICS 561720" },
      { title: "Grounds & Landscaping", subtitle: "Curb appeal, maintained", body: "Mowing, grounds maintenance, and seasonal services coordinated through qualified partners.", bullets: ["Grounds maintenance", "Seasonal services", "Site standards"], href: "/naics-561730", linkLabel: "NAICS 561730" },
      { title: "Environmental & Waste", subtitle: "Clean sites, documented", body: "Waste, recycling, and specialty collection support coordinated through qualified hauling partners.", bullets: ["Solid waste support", "Recycling programs", "Secure shredding coordination"], href: "/naics-562111", linkLabel: "NAICS 562111" },
      { title: "Facility Support", subtitle: "Day-to-day operations", body: "Site support, work-order coordination, and QA reporting under one accountable manager.", bullets: ["Work-order coordination", "QA inspections", "Reporting"], href: "/naics-561210", linkLabel: "NAICS 561210" },
      { title: "Specialty Building Services", subtitle: "Beyond routine cleaning", body: "Window cleaning, pressure washing, and specialty services — coordinated and quality-checked.", bullets: ["Window cleaning", "Pressure washing", "Gutter cleaning"], href: "/naics-561790", linkLabel: "NAICS 561790" },
      { title: "Supplies & Consumables", subtitle: "Never run out", body: "Paper, tissue, liners, and janitorial consumables sourced and delivered on schedule.", bullets: ["Copier & office paper", "Tissue & towel products", "Scheduled replenishment"], href: "/naics-424130", linkLabel: "NAICS 424130" },
    ],
    processTitle: "Assess. Plan. Deliver. Inspect.", process: stdProcess,
    chipsLabel: "Who We Serve", chipsTitle: "Sites we support", chips: ["Government Facilities", "Commercial Offices", "Schools", "Retail Sites", "Industrial Sites", "Prime Contractors"],
  },
  "facility-services": {
    image: { src: "/images/facility-team.webp", alt: "iVIbeZ facility support team at a Maryland commercial site" },
    cardsLabel: "Capabilities", cardsTitle: "Registered NAICS, managed delivery",
    cardsIntro: "SAM.gov registered prime — contract management, scheduling, QA, and reporting by iVIbeZ; on-site work by qualified partners.",
    cards: [
      { title: "561210 Facilities Support", subtitle: "Operations support", body: "Day-to-day facilities support with one accountable prime.", href: "/naics-561210", linkLabel: "View capability" },
      { title: "561720 Janitorial", subtitle: "Cleaning services", body: "Routine and periodic janitorial scheduled around your operations.", href: "/naics-561720", linkLabel: "View capability" },
      { title: "424130 Paper Supplies", subtitle: "Consumables", body: "Paper and facility consumables, delivered on schedule.", href: "/naics-424130", linkLabel: "View capability" },
    ],
    processTitle: "How we deliver", process: stdProcess,
    chipsLabel: "Footprint", chipsTitle: "Where we serve", chips: ["Maryland", "Delaware", "Virginia", "Washington, D.C.", "Pennsylvania", "New Jersey"],
  },
  "gov-home": {
    image: { src: "/images/government-site.webp", alt: "Government facility in Maryland supported by SAM.gov-registered iVIbeZ Solutions" },
    cardsLabel: "Government", cardsTitle: "Accountable prime contracting",
    cards: [
      { title: "Facility & Janitorial", subtitle: "NAICS 561210 · 561720", body: "Managed facility and custodial services with documented QA.", href: "/facility-services", linkLabel: "Facility capabilities" },
      { title: "Environmental & Waste", subtitle: "NAICS 562111 · 562119 · 562999", body: "Waste and recycling support through qualified partners.", href: "/naics-562111", linkLabel: "Waste capabilities" },
      { title: "Supplies & Professional", subtitle: "NAICS 424130 + professional services", body: "Consumables, program support, data, and documentation.", href: "/government-contracting", linkLabel: "Government contracting" },
    ],
    processTitle: "From requirement to reporting", process: stdProcess,
    chipsLabel: "Registration", chipsTitle: "Ready to engage", chips: ["SAM.gov Registered", "UEI FBS8CKY5EDS5", "CAGE 19VS8", "Army Reserve–Owned", "OSHA 30 Leadership"],
  },
  faq: {
    cardsLabel: "FAQ", cardsTitle: "Start with the essentials",
    cards: [
      { title: "Selling a Property", subtitle: "As-is, no obligation", body: "Any condition, flexible timeline, terms stated up front before you decide.", href: "/seller", linkLabel: "For sellers" },
      { title: "Partnering", subtitle: "Realtors & investors", body: "Off-market collaboration for realtors and matched opportunities for investors.", href: "/realtors", linkLabel: "Partner with us" },
      { title: "Government & Facilities", subtitle: "SAM.gov registered prime", body: "Facility, janitorial, waste, supplies, and professional services across six states.", href: "/government-contracting", linkLabel: "Government contracting" },
    ],
    processTitle: "Still deciding? Here is the path", process: stdProcess,
    chipsLabel: "Topics", chipsTitle: "Common topics", chips: ["Cash Offers", "Referrals — $500", "Closing Timelines", "Investing", "Facility Services", "Privacy"],
  },
  appointments: {
    image: { src: "/images/professional-team.webp", alt: "Free property consultation with the iVIbeZ Solutions Maryland team" },
    cardsLabel: "Appointments", cardsTitle: "What we can cover together",
    cards: [
      { title: "Sell Your Property", subtitle: "Free evaluation", body: "Condition, timeline, and what a fair as-is offer could look like.", href: "/seller-lead-sheet", linkLabel: "Start intake" },
      { title: "Partner or Invest", subtitle: "Realtors & investors", body: "Your buy box, listings, and how collaboration could work.", href: "/realtors", linkLabel: "Partner options" },
      { title: "Facility or Government", subtitle: "Requirement review", body: "Scope, site, NAICS alignment, and proposal next steps.", href: "/request-service", linkLabel: "Request a service" },
    ],
    processTitle: "Booking is simple", process: stdProcess,
    chipsLabel: "Good To Know", chipsTitle: "Before we talk", chips: ["Mon–Fri 8 AM–6 PM EST", "302-468-7119", "Contact@ivibezsolutions.com", "No Obligation"],
  },
  "referral-form": {
    image: { src: "/images/property-sellers.webp", alt: "Referring a Maryland home seller to iVIbeZ Solutions for a cash offer" },
    cardsLabel: "Referrals", cardsTitle: "Why refer to iVIbeZ",
    cards: [
      { title: "Earn $500", subtitle: "Paid at closing", body: "When your referred seller's deal closes, you receive $500. Simple and documented." },
      { title: "Seller Treated Fairly", subtitle: "No pressure, ever", body: "Confidential evaluation, written offer, and no obligation to accept." },
      { title: "Any Situation", subtitle: "As-is welcome", body: "Inherited, distressed, tenant-occupied, or simply ready to move on." },
    ],
    processTitle: "Referral to reward", process: stdProcess,
    chipsLabel: "Who To Refer", chipsTitle: "Good referrals", chips: ["Inherited Homes", "Distressed Properties", "Tired Landlords", "Downsizing Sellers", "Vacant Homes"],
  },
  reviews: {
    cardsLabel: "Reviews & Referrals", cardsTitle: "Trust is built in the open",
    cards: [
      { title: "Share Feedback", subtitle: "Tell us how we did", body: "Worked with iVIbeZ? Your feedback helps us improve and helps the next client decide.", href: "/contact-us", linkLabel: "Send feedback" },
      { title: "Refer a Seller", subtitle: "Earn $500 at closing", body: "Know someone who needs to sell as-is? Refer them and earn when the deal closes.", href: "/referral-form", linkLabel: "Refer now" },
      { title: "Work With Us", subtitle: "Start a conversation", body: "Property, facility, professional, or government — tell us the requirement.", href: "/request-service", linkLabel: "Request a service" },
    ],
    processTitle: "How we earn reviews", process: stdProcess,
    chipsLabel: "Standards", chipsTitle: "What clients can expect", chips: ["Clear Communication", "Written Terms", "No Hidden Fees", "Documented QA", "Follow-Through"],
  },
  "contact-us": {
    image: { src: "/images/professional-team.webp", alt: "iVIbeZ Solutions Maryland team ready to help sell a house or deliver facility services" },
    cardsLabel: "Contact", cardsTitle: "Choose your fastest path",
    cards: [
      { title: "Request a Service", subtitle: "No account needed", body: "Commercial, individual, or government — send the requirement and we respond with next steps.", href: "/request-service", linkLabel: "Request now" },
      { title: "Sell Your Property", subtitle: "Free evaluation", body: "Five short steps to a fair, no-obligation cash offer.", href: "/seller-lead-sheet", linkLabel: "Get evaluation" },
      { title: "Government Inquiry", subtitle: "Capability & NAICS", body: "UEI/CAGE verification, capability statement, and proposal inquiries.", href: "/contact-us-gov", linkLabel: "Contracting inquiries" },
    ],
    chipsLabel: "Reach Us", chipsTitle: "Direct contact", chips: ["302-468-7119", "Contact@ivibezsolutions.com", "Mon–Fri 8 AM–6 PM EST", "Maryland Based"],
  },
  "contact-us-gov": {
    image: { src: "/images/government-site.webp", alt: "Government facility and contracting support by iVIbeZ Solutions" },
    cardsLabel: "Government Contact", cardsTitle: "What contracting officers ask us",
    cards: [
      { title: "Capability Statement", subtitle: "Download the PDF", body: "Core competencies, NAICS, registration, and company snapshot in one document.", href: "/capability-statement.pdf", linkLabel: "Download PDF" },
      { title: "NAICS Alignment", subtitle: "10 registered codes", body: "Facility, janitorial, landscaping, waste, paper, real-estate support, and construction coordination.", href: "/facility-services", linkLabel: "View NAICS" },
      { title: "Prime Delivery Model", subtitle: "Managed, documented", body: "iVIbeZ manages contract, scheduling, QA, and reporting; qualified partners perform on site.", href: "/government-contracting", linkLabel: "How we deliver" },
    ],
    processTitle: "Inquiry to response", process: stdProcess,
    chipsLabel: "Registration", chipsTitle: "At a glance", chips: ["SAM.gov Registered", "UEI FBS8CKY5EDS5", "CAGE 19VS8", "MD · DE · VA · DC · PA · NJ"],
  },
  "pi-information-request-self": {
    cardsLabel: "Privacy Rights", cardsTitle: "Your information, your choices",
    cards: [
      { title: "Access", subtitle: "See what we hold", body: "Request a copy of the personal information we hold about you." },
      { title: "Correction", subtitle: "Fix what's wrong", body: "Ask us to correct inaccurate account or contact details." },
      { title: "Deletion", subtitle: "Remove your data", body: "Ask us to delete your information, subject to legal and contract retention." },
    ],
    chipsLabel: "Also", chipsTitle: "Read more", chips: ["Privacy Policy", "Terms of Use", "Contact@ivibezsolutions.com"],
  },
};

/** Generic rich sections for NAICS capability pages. */
export function naicsExtras(code: string, bullets: string[]): PageExtras {
  return {
    image: { src: "/images/government-site.webp", alt: `NAICS ${code} government services delivered by SAM.gov-registered iVIbeZ Solutions in Maryland, DC and Virginia` },
    cardsLabel: `NAICS ${code}`, cardsTitle: "What we provide",
    cardsIntro: "Managed by iVIbeZ as prime — scheduling, quality assurance, and reporting included.",
    cards: bullets.map((b) => ({ title: b, subtitle: `NAICS ${code}`, body: "Scoped, scheduled, and quality-checked under iVIbeZ contract management, with qualified partners performing on-site work where required." })),
    processTitle: "How we deliver", process: stdProcess,
    chipsLabel: "Registration", chipsTitle: "Ready to engage", chips: ["SAM.gov Registered", "UEI FBS8CKY5EDS5", "CAGE 19VS8", "MD · DE · VA · DC · PA · NJ"],
  };
}
