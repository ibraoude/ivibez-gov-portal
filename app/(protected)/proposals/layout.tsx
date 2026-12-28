import type { Metadata } from "next";
import type { ReactNode } from "react";

// Page title for this client-component route (same pattern as crm/layout.tsx).
export const metadata: Metadata = { title: "Proposals" };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
