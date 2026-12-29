// Shared public-website content for iVIbeZ Solutions LLC.
// Facts here are the single source used across the public pages.

export const SITE_URL = "https://www.ivibezsolutions.com";
export const COMPANY_NAME = "iVIbeZ Solutions LLC";
export const PHONE_DISPLAY = "302-468-7119";
export const PHONE_HREF = "tel:+13024687119";
export const EMAIL = "Contact@ivibezsolutions.com";
export const UEI = "FBS8CKY5EDS5";
export const CAGE = "19VS8";
export const LOCATION = "Maryland";
export const ARMY_RESERVE_FOOTER_LINE =
  "Army Reserve–owned · Maryland / DC / Virginia";
export const ARMY_RESERVE_DISCLAIMER =
  "iVIbeZ Solutions LLC is a private company. Not endorsed by the U.S. Army or Department of Defense.";
export const FOOTPRINT_SHORT = "MD · DE · VA · DC · PA · NJ";
export const FOOTPRINT_LONG =
  "Maryland, Delaware, Virginia, Washington, D.C., Pennsylvania, and New Jersey";

export const NAV_LINKS = [
  { href: "/", label: "Home" },
  { href: "/services", label: "Services" },
  { href: "/#who-we-serve", label: "Who We Serve" },
  { href: "/about", label: "About" },
  { href: "/faq", label: "Resources / FAQ" },
  { href: "/contact", label: "Contact" },
] as const;

/** Services mega-menu entries (header + footer). */
export const SERVICE_MENU = [
  {
    href: "/property-solutions",
    label: "Property Solutions",
    description: "Buying, selling, investment, and property support",
  },
  {
    href: "/facility-solutions",
    label: "Facility Solutions",
    description: "Janitorial, building, environmental, and site support",
  },
  {
    href: "/government-contracting",
    label: "Government Contracting",
    description: "SAM.gov-registered prime and subcontracting support",
  },
  {
    href: "/services#professional",
    label: "Professional Services",
    description: "Project, program, consulting, and data services",
  },
  {
    href: "/services#technology",
    label: "Technology / IT",
    description: "IT support and secure data destruction coordination",
  },
  {
    href: "/real-estate-services",
    label: "Real Estate Services",
    description: "For sellers, realtors, and investors",
  },
  {
    href: "/seller",
    label: "Sell Your House Fast in Maryland",
    description: "Cash offer for your home as-is, in any condition — no repairs, no obligation",
  },
] as const;

/** NAICS capability pages, in menu order. */
export const NAICS_PAGES = [
  { code: "561210", description: "Facilities Support Services" },
  { code: "561720", description: "Janitorial Services" },
  { code: "424130", description: "Industrial and Personal Service Paper Merchant Wholesalers" },
  { code: "561790", description: "Other Services to Buildings and Dwellings" },
  { code: "561990", description: "All Other Support Services" },
  { code: "562111", description: "Solid Waste Collection" },
  { code: "236220", description: "Commercial and Institutional Building Construction" },
  { code: "531390", description: "Other Activities Related to Real Estate" },
  { code: "561730", description: "Landscaping Services" },
  { code: "562119", description: "Other Waste Collection" },
] as const;

export const FOOTER_LINKS = [
  { href: "/seller", label: "Sell Your House Fast in Maryland" },
  { href: "/realtors", label: "Realtors" },
  { href: "/investors", label: "Investors" },
  { href: "/real-estate-services", label: "Real Estate Services" },
  { href: "/facility-solutions", label: "Facility Solutions" },
  { href: "/government-contracting", label: "Government Contracting" },
  { href: "/appointments", label: "Appointments" },
  { href: "/referral-form", label: "Refer a Seller ($500)" },
  { href: "/referral-terms", label: "Referral Terms" },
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

/** Full SAM.gov-registered NAICS list (Entity Information, Sep 2026); 561210 is primary. */
export const NAICS_CODES = [
  { code: "561210", description: "Facilities Support Services" },
  { code: "236118", description: "Residential Remodelers" },
  { code: "236220", description: "Commercial and Institutional Building Construction" },
  { code: "238390", description: "Other Building Finishing Contractors" },
  { code: "238990", description: "All Other Specialty Trade Contractors" },
  { code: "424130", description: "Industrial and Personal Service Paper Merchant Wholesalers" },
  { code: "484220", description: "Specialized Freight (Except Used Goods) Trucking, Local" },
  { code: "488490", description: "Other Support Activities for Road Transportation" },
  { code: "513210", description: "Software Publishers" },
  { code: "518210", description: "Computing Infrastructure Providers, Data Processing, Web Hosting, and Related Services" },
  { code: "531311", description: "Residential Property Managers" },
  { code: "531312", description: "Nonresidential Property Managers" },
  { code: "531320", description: "Offices of Real Estate Appraisers" },
  { code: "531390", description: "Other Activities Related to Real Estate" },
  { code: "541370", description: "Surveying and Mapping (Except Geophysical) Services" },
  { code: "541511", description: "Custom Computer Programming Services" },
  { code: "541512", description: "Computer Systems Design Services" },
  { code: "541513", description: "Computer Facilities Management Services" },
  { code: "541519", description: "Other Computer Related Services" },
  { code: "541611", description: "Administrative Management and General Management Consulting Services" },
  { code: "541612", description: "Human Resources Consulting Services" },
  { code: "541613", description: "Marketing Consulting Services" },
  { code: "541614", description: "Process, Physical Distribution, and Logistics Consulting Services" },
  { code: "541618", description: "Other Management Consulting Services" },
  { code: "541690", description: "Other Scientific and Technical Consulting Services" },
  { code: "541715", description: "Research and Development in the Physical, Engineering, and Life Sciences (Except Nanotechnology and Biotechnology)" },
  { code: "541990", description: "All Other Professional, Scientific, and Technical Services" },
  { code: "561110", description: "Office Administrative Services" },
  { code: "561311", description: "Employment Placement Agencies" },
  { code: "561320", description: "Temporary Help Services" },
  { code: "561720", description: "Janitorial Services" },
  { code: "561730", description: "Landscaping Services" },
  { code: "561740", description: "Carpet and Upholstery Cleaning Services" },
  { code: "561790", description: "Other Services to Buildings and Dwellings" },
  { code: "561990", description: "All Other Support Services" },
  { code: "562111", description: "Solid Waste Collection" },
  { code: "562119", description: "Other Waste Collection" },
  { code: "562910", description: "Remediation Services" },
  { code: "562998", description: "All Other Miscellaneous Waste Management Services" },
  { code: "611420", description: "Computer Training" },
] as const;

export const ORGANIZATION_JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": ["Organization","LocalBusiness"], "@id": `${SITE_URL}/#organization`, name: COMPANY_NAME, legalName: COMPANY_NAME,
      url: `${SITE_URL}/`, email: EMAIL, telephone: "+1-302-468-7119",
      logo: `${SITE_URL}/logo.png`, image: `${SITE_URL}/images/og-ivibez-solutions-maryland-property-facility-services.webp`,
      description: "Maryland-based property solutions, cash home buying, facility, professional, technology, and SAM.gov-registered government contracting services.",
      slogan: "Property. Projects. Professional Services.",
      address: { "@type": "PostalAddress", addressRegion: "MD", addressCountry: "US" },
      areaServed: ["Maryland","Washington, D.C.","Virginia","Delaware","Pennsylvania","New Jersey"].map((name)=>({"@type":"AdministrativeArea",name})),
      contactPoint: { "@type":"ContactPoint", telephone:"+1-302-468-7119", email:EMAIL, contactType:"customer service", areaServed:"US", availableLanguage:"English" },
      openingHoursSpecification: { "@type":"OpeningHoursSpecification", dayOfWeek:["Monday","Tuesday","Wednesday","Thursday","Friday"], opens:"08:00", closes:"18:00" },
      knowsAbout: ["Selling a house as-is in Maryland","Cash home offers","Property solutions","Janitorial services","Facility support","Government contracting"],
      identifier: [ { "@type": "PropertyValue", name: "UEI", value: UEI }, { "@type": "PropertyValue", name: "CAGE", value: CAGE } ] },
    { "@type": "WebSite", "@id": `${SITE_URL}/#website`, url: `${SITE_URL}/`, name: COMPANY_NAME, publisher: { "@id": `${SITE_URL}/#organization` }, inLanguage: "en-US" },
  ],
} as const;
