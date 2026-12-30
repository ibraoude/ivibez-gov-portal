import type { Metadata } from "next";
import type { ReactNode } from "react";

// Page title for this client-component route.
export const metadata: Metadata = { title: "Bid Opportunities" };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
