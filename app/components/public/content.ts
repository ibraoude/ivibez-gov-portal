// Shared public-website content for iVIbeZ Solutions LLC.
// Facts here are the single source used across the public pages.

export const SITE_URL = "https://www.ivibezsolutions.com";
export const COMPANY_NAME = "iVIbeZ Solutions LLC";
export const PHONE_DISPLAY = "302-468-7119";
export const PHONE_HREF = "tel:+13024687119";
export const EMAIL = "iedou@ivibezsolutions.com";
export const UEI = "FBS8CKY5EDS5";
export const CAGE = "19VS8";
export const LOCATION = "Glen Burnie, MD";
export const FOOTPRINT_SHORT = "MD · DE · VA · DC · PA · NJ";
export const FOOTPRINT_LONG =
  "Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey";

export const NAV_LINKS = [
  { href: "/", label: "Home" },
  { href: "/about", label: "About" },
  { href: "/services", label: "Services" },
  { href: "/property-solutions", label: "Property" },
  { href: "/facility-solutions", label: "Facilities" },
  { href: "/government-contracting", label: "Government" },
  { href: "/faq", label: "FAQ" },
  { href: "/contact", label: "Contact" },
] as const;

export const FOOTER_LINKS = [
  { href: "/seller", label: "Sell Your Property" },
  { href: "/realtors", label: "Realtors" },
  { href: "/investors", label: "Investors" },
  { href: "/real-estate-services", label: "Real Estate Services" },
  { href: "/facility-services", label: "Facility Services by NAICS" },
  { href: "/gov-home", label: "Government Services" },
  { href: "/appointments", label: "Appointments" },
  { href: "/referral-form", label: "Refer a Seller ($500)" },
  { href: "/reviews", label: "Reviews & Referrals" },
  { href: "/contact-us-gov", label: "Contracting Inquiries" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms-of-use", label: "Terms of Use" },
] as const;

export type Service = {
  naics: string;
  title: string;
  description: string;
};

export const SERVICES: Service[] = [
  {
    naics: "NAICS 561720",
    title: "Janitorial Services",
    description:
      "Routine and periodic cleaning for offices and facilities, scheduled around your operations with documented quality checks.",
  },
  {
    naics: "NAICS 561210 / 561790",
    title: "Facility Support Services",
    description:
      "Day-to-day facility support and operations assistance, coordinated by iVIbeZ as prime contractor.",
  },
  {
    naics: "NAICS 424130",
    title: "Paper & Janitorial Supplies",
    description:
      "Copier paper and facility consumables sourced and delivered to keep your workplace stocked.",
  },
  {
    naics: "NAICS 561990",
    title: "Secure Data Destruction",
    description:
      "Secure destruction services coordinated through qualified partners, with chain-of-custody discipline.",
  },
  {
    naics: "NAICS 562111",
    title: "Waste Collection Support",
    description:
      "Solid waste collection support services for facilities and sites across our service footprint.",
  },
  {
    naics: "Professional Services",
    title: "Professional & Data Services",
    description:
      "Financial management and data analysis support from experienced professionals.",
  },
];

export const NAICS_CODES = [
  { code: "561210", description: "Facilities Support Services" },
  { code: "561720", description: "Janitorial Services" },
  {
    code: "424130",
    description: "Industrial and Personal Service Paper Merchant Wholesalers",
  },
  { code: "561790", description: "Other Services to Buildings and Dwellings" },
  { code: "561990", description: "All Other Support Services" },
  { code: "562111", description: "Solid Waste Collection" },
] as const;

export const ORGANIZATION_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: COMPANY_NAME,
  url: `${SITE_URL}/`,
  email: EMAIL,
  telephone: "+1-302-468-7119",
  address: {
    "@type": "PostalAddress",
    addressLocality: "Glen Burnie",
    addressRegion: "MD",
    addressCountry: "US",
  },
  areaServed: [
    "Maryland",
    "Delaware",
    "Virginia",
    "Washington, D.C.",
    "Pennsylvania",
    "New Jersey",
  ],
  identifier: [
    { "@type": "PropertyValue", name: "UEI", value: UEI },
    { "@type": "PropertyValue", name: "CAGE", value: CAGE },
  ],
} as const;
