import type { MetadataRoute } from "next";
import { SITE_URL } from "./components/public/content";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Portal / authenticated areas are not for indexing.
      disallow: [
        "/api/",
        "/auth/",
        "/login",
        "/signup",
        "/logout",
        "/accept",
        "/invite/",
        "/dashboard",
        "/contracts",
        "/awards",
        "/requests",
        "/members",
        "/reports",
        "/settings",
        "/vendor/",
        "/billing/",
        "/payments",
        "/audit",
        "/invitations",
        "/whoami","/crm","/employees","/contractors","/contractor","/contractor-applications","/client","/inbox","/proposals","/expenses","/my-work","/notifications","/team",
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
