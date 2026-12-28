import type { Metadata } from "next";
import type { ReactNode } from "react";

// IV-10: page title for this client-component route.
export const metadata: Metadata = { title: "Membership Requests" };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
