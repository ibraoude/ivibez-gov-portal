
// app/whoami/page.tsx
import { createClient } from "@/lib/supabase/server";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "My Account" };


export default async function WhoAmI() {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();

  let profile: any = null, error: any = null;
  if (user) {
    const result = await supabase
      .from("profiles")
      .select("id, user_id, org_id")
      .or(`id.eq.${user.id},user_id.eq.${user.id}`) // match either column to see what returns
      .maybeSingle();
    profile = result.data;
    error = result.error?.message ?? null;
  }

  return (
    <pre style={{ padding: 16 }}>
      {JSON.stringify({ user, profile, error }, null, 2)}
    </pre>
  );
}
