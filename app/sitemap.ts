import type { MetadataRoute } from "next";
import { SITE_URL } from "./components/public/content";

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified=new Date();
  return [
    { lastModified, url: `${SITE_URL}/`, changeFrequency: "monthly", priority: 1.0 },
    { lastModified, url: `${SITE_URL}/services`, changeFrequency: "monthly", priority: 0.9 },
    { lastModified, url: `${SITE_URL}/government-contracting`, changeFrequency: "monthly", priority: 0.9 },
    { lastModified, url: `${SITE_URL}/request-service`, changeFrequency: "monthly", priority: 0.9 },
    { lastModified, url: `${SITE_URL}/contractor-apply`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/contact`, changeFrequency: "monthly", priority: 0.8 },
    { lastModified, url: `${SITE_URL}/about`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/contact-us`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/seller`, changeFrequency: "monthly", priority: 1.0 },
    { lastModified, url: `${SITE_URL}/realtors`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/investors`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/appointments`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/faq`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/referral-form`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/seller-lead-sheet`, changeFrequency: "monthly", priority: 0.95 },
    { lastModified, url: `${SITE_URL}/pi-information-request-self`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/terms-of-use`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/privacy`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/reviews`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/gov-home`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/contact-us-gov`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/real-estate-services`, changeFrequency: "monthly", priority: 0.9 },
    { lastModified, url: `${SITE_URL}/property-solutions`, changeFrequency: "monthly", priority: 0.9 },
    { lastModified, url: `${SITE_URL}/facility-solutions`, changeFrequency: "monthly", priority: 0.9 },
    { lastModified, url: `${SITE_URL}/facility-services`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-424130`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-531390`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-562111`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-561790`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-561730`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-561720`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-562119`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-561210`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-236220`, changeFrequency: "monthly", priority: 0.7 },
    { lastModified, url: `${SITE_URL}/naics-562999`, changeFrequency: "monthly", priority: 0.7 },
  ];
}
