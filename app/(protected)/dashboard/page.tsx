
// app/(protected)/dashboard/page.tsx
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServerClient } from "@supabase/ssr";
import DashboardClient from "./DashboardClient";
import ProtectedPage from "@/components/auth/ProtectedPage";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Dashboard" };


// (Optional) If you keep the type in a shared file, import it instead.
// import type { GovernmentContract } from "@/types";
interface GovernmentContract {
  id: string;
  contract_number?: string;
  tracking_id: string;
  gov_type: string;
  title: string;
  status: string;
  final_amount?: number | null; // null when masked for employees (contracts_visible)
  owner_id?: string | null;
  period_of_performance?: string;
  progress_percentage?: number;
  created_at: string;
  last_updated?: string;
  period_start?: Date | string;
  period_end?: Date | string;
}

export default async function Page() {
  const cookieStore = await cookies();

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll() {},
      },
    }
  );

  // Server-side auth check (no spinner)
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?returnTo=/dashboard");
  }

  // Fetch initial data on the server for instant paint. contracts_visible
  // (0016) scopes rows to the caller and masks final_amount for employees;
  // never read the base contracts table here. Explicit columns only.
  const CONTRACT_COLS =
    "id,tracking_id,contract_number,gov_type,title,status,final_amount,period_of_performance,progress_percentage,created_at,last_updated,period_start,period_end,owner_id";
  const first = await supabase
    .from("contracts_visible")
    .select(CONTRACT_COLS)
    .order("created_at", { ascending: false });
  let data: unknown = first.data;
  if (first.error) {
    // View may not expose owner_id yet — retry without it rather than
    // falling back to the unmasked base table.
    const retry = await supabase
      .from("contracts_visible")
      .select(CONTRACT_COLS.replace(",owner_id", ""))
      .order("created_at", { ascending: false });
    data = retry.data;
  }

  // ✅ Normalize null -> [] and keep a precise type
  const contracts: GovernmentContract[] = (data ?? []) as GovernmentContract[];

  return (
    <ProtectedPage permission="viewReports">
      <DashboardClient user={user} initialContracts={contracts} />
    </ProtectedPage>
  );
}
