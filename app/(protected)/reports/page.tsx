import ProtectedPage from "@/components/auth/ProtectedPage";
import ReportsPage from "./ReportsPage";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Reports" };


export default function Page() {
  return (
    <ProtectedPage permission="viewReports">
      <ReportsPage />
    </ProtectedPage>
  );
}