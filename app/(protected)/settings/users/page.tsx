import ProtectedPage from "@/components/auth/ProtectedPage";
import UsersDirectoryPage from "./UsersDirectoryPage";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Users" };


export default function Page() {
  return (
    <ProtectedPage>
      <UsersDirectoryPage />
    </ProtectedPage>
  );
}