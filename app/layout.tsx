
// app/layout.tsx
import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Providers from "./providers"; // client providers (theme + motion)
import AuthHashRedirect from "./components/AuthHashRedirect";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const viewport: Viewport = {
  themeColor: "#0a1f44",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://www.ivibezsolutions.com"),
  // PWA (Part C): installable + web-push. The service worker is only
  // registered from the signed-in notifications UI on opt-in, never
  // for public visitors, and it does no caching.
  manifest: "/manifest.webmanifest",
  applicationName: "iVIbeZ",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48 64x64", type: "image/x-icon" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: [{ url: "/favicon.ico", type: "image/x-icon" }],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  appleWebApp: { capable: true, title: "iVIbeZ", statusBarStyle: "default" },
  title: {
    default:
      "iVIbeZ Solutions LLC | Janitorial, Facility Support & Government Contracting",
    template: "%s | iVIbeZ Solutions LLC",
  },
  description:
    "iVIbeZ Solutions LLC — SAM.gov registered janitorial, facility support, paper supplies, secure data destruction, and professional services in MD, DE, VA, DC, PA, and NJ. UEI FBS8CKY5EDS5, CAGE 19VS8.",
  keywords: ["sell my house fast Maryland","cash offer for house Maryland","sell house as-is","property solutions Maryland","janitorial services Maryland","facility support","government contracting","SAM.gov registered"],
  robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 } },
  openGraph: {
    type: "website", siteName: "iVIbeZ Solutions LLC", locale: "en_US",
    title: "iVIbeZ Solutions LLC | Sell Your House Fast in Maryland, Facility & Government Services",
    description: "Sell your Maryland home as-is for a fair cash offer, or engage SAM.gov-registered facility, professional, and government contracting services across MD, DC, VA, DE, PA, and NJ.",
    url: "/",
    images: [{ url: "/images/og-ivibez-solutions-maryland-property-facility-services.webp", width: 1200, height: 630, alt: "iVIbeZ Solutions LLC property, facility and government services in Maryland" }],
  },
  twitter: { card: "summary_large_image", images: ["/images/og-ivibez-solutions-maryland-property-facility-services.webp"] },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const siteKey = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* reCAPTCHA v3, loaded lazily (idle) so it does not block first paint */}
        {siteKey && (
          <Script
            src={`https://www.google.com/recaptcha/api.js?render=${siteKey}`}
            strategy="lazyOnload"
          />
        )}
      </head>

      {/* Global light/dark surfaces + font vars */}
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased min-h-screen
                    bg-gray-50 text-gray-900`}
      >
        <AuthHashRedirect />
        <Providers>
          <div className="min-h-screen">{children}</div>
        </Providers>
      </body>
    </html>
  );
}
