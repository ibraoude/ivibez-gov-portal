import ProtectedPage from "@/components/auth/ProtectedPage";
import RequestsPage from "./RequestsPage";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Requests" };


export default function Page() {
  return (
    <ProtectedPage>
      <RequestsPage />
    </ProtectedPage>
  );
}