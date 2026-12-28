import OrganizationsDirectoryPage from "./OrganizationsDirectoryPage";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Organizations" };


export default function Page() {
  return <OrganizationsDirectoryPage />;
}