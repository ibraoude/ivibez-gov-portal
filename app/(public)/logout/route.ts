
// app/logout/route.ts
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { siteBaseUrl } from "@/lib/site-url";

export async function GET() {
  // Shared SSR client: getAll/setAll write the cleared auth cookies
  // onto this route handler's response.
  const supabase = await createClient();

  // Revoke refresh token AND clear cookies on the response
  await supabase.auth.signOut({ scope: "global" });

  // Redirect to /login (no user now, so proxy won't bounce back)
  const res = NextResponse.redirect(new URL("/login", siteBaseUrl()));
  return res;
}
