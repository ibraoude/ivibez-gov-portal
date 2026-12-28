import { Suspense } from "react";
import SignupClient from "./SignupClient";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Create Your Account" };


export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <Suspense fallback={<div className="p-6 text-center">Loading signup...</div>}>
      <SignupClient />
    </Suspense>
  );
}