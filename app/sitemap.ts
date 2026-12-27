import type { MetadataRoute } from "next";
import { SITE_URL } from "./components/public/content";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, changeFrequency: "monthly", priority: 1.0 },
    { url: `${SITE_URL}/services`, changeFrequency: "monthly", priority: 0.9 },
    {
      url: `${SITE_URL}/government-contracting`,
      changeFrequency: "monthly",
      priority: 0.9,
    },
    { url: `${SITE_URL}/contact`, changeFrequency: "monthly", priority: 0.8 },
  ];
}
