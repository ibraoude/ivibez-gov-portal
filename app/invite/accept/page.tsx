import { Suspense } from "react";
import AcceptInviteClient from "./AcceptInviteClient";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Accept Invitation" };


export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <Suspense fallback={<div className="p-10 text-center">Loading invitation...</div>}>
      <AcceptInviteClient />
    </Suspense>
  );
}