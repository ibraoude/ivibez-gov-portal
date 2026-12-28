import { Suspense } from "react";
import NewOrganizationClient from "./NewOrganizationClient";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "New Organization" };


export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <Suspense fallback={<div className="p-6">Loading organization setup...</div>}>
      <NewOrganizationClient />
    </Suspense>
  );
}