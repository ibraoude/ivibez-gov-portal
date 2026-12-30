/* eslint-disable @typescript-eslint/no-explicit-any -- 0035 tables are not in generated Database types yet. */
import type { Metadata } from "next";
import Link from "next/link";
import PublicShell from "../../components/public/PublicShell";
import { createServiceClient } from "@/lib/supabase/service";
import {
  resolveReferralStatusToken, referralShareUrl,
} from "@/lib/referrals/server";
import {
  REFERRAL_STATUS_LABELS, REFERRAL_STATUS_PUBLIC, REFERRAL_TYPE_LABELS,
  REWARD_STATUS_LABELS, referralMoney,
  type ReferralStatus, type ReferralType, type RewardStatus,
} from "@/lib/referrals/shared";

// Signed-link referral status page: /referral-status/[token] — the
// referrer tracks their referrals + rewards with no account. The
// token is the credential (hashed at rest, expiring, rotated on every
// re-send), so this route must never be indexed. Only the referrer's
// own referrals are shown, with referee contact details masked.
export const metadata: Metadata = {
  title: "My referral status",
  description: "Track your iVIbeZ referrals and rewards through your secure link. No account needed.",
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
};
export const dynamic = "force-dynamic";

function InvalidLink() {
  return (
    <PublicShell>
      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">Referrals</div>
          <h1>This status link is not valid.</h1>
          <p className="lead">
            It may have expired, or a newer link was emailed to you (each
            new link replaces the old one). Use the most recent email from
            us, or request a fresh link below — no account needed.
          </p>
          <div className="hero-buttons">
            <Link href="/referral-form" className="btn btn-primary">
              Get a fresh referral link
            </Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

export default async function Page({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  let partner: any = null;
  let referrals: any[] = [];
  try {
    const svc = createServiceClient() as any;
    const resolved = await resolveReferralStatusToken(svc, token);
    if (resolved.ok) {
      partner = resolved.partner;
      const { data } = await svc.from("referrals")
        .select("id,referral_type,referee_name,service_interest," +
          "property_address,status,reward_amount,reward_status," +
          "reward_paid_at,created_at,updated_at")
        .eq("partner_id", partner.id)
        .order("created_at", { ascending: false }).limit(200);
      referrals = data ?? [];
    }
  } catch {
    partner = null;
  }
  if (!partner) return <InvalidLink />;

  const shareUrl = referralShareUrl(partner.code);
  const pendingTotal = referrals
    .filter((r) => ["pending", "approved"].includes(r.reward_status))
    .reduce((s, r) => s + Number(r.reward_amount ?? 0), 0);
  const paidTotal = referrals
    .filter((r) => r.reward_status === "paid")
    .reduce((s, r) => s + Number(r.reward_amount ?? 0), 0);

  return (
    <PublicShell>
      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">My Referrals</div>
          <h1>Your referral status, {String(partner.name).split(/\s+/)[0]}.</h1>
          <p className="lead">
            Code <strong>{partner.code}</strong> · {referrals.length}{" "}
            referral{referrals.length === 1 ? "" : "s"}
            {pendingTotal > 0 && <> · {referralMoney(pendingTotal)} reward pending/approved</>}
            {paidTotal > 0 && <> · {referralMoney(paidTotal)} paid</>}
          </p>
          <div className="hero-buttons">
            <Link href="/referral-form" className="btn btn-primary">
              Refer someone else
            </Link>
          </div>
        </div>
      </section>
      <section className="page-body">
        <div className="container grid items-start gap-14 lg:grid-cols-[1.25fr_0.75fr]">
          <div>
            {referrals.length === 0 ? (
              <div className="prose-block">
                <h2>No referrals yet</h2>
                <p>
                  Share your link below or submit a referral and it will
                  appear here with its status and any reward.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#d9dfe9] border border-[#d9dfe9] bg-white">
                {referrals.map((r) => {
                  const status = r.status as ReferralStatus;
                  const reward = r.reward_status as RewardStatus;
                  return (
                    <li key={r.id} className="p-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="font-bold text-[#0A1F44]">{r.referee_name}</p>
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                          status === "closed_won" || status === "converted"
                            ? "bg-emerald-100 text-emerald-800"
                            : ["closed_lost", "rejected", "duplicate"].includes(status)
                              ? "bg-slate-100 text-slate-700"
                              : "bg-blue-100 text-blue-800"}`}>
                          {REFERRAL_STATUS_LABELS[status] ?? status}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[#5b6a84]">
                        {REFERRAL_TYPE_LABELS[r.referral_type as ReferralType] ?? r.referral_type}
                        {r.property_address ? ` · ${r.property_address}` : ""}
                        {r.service_interest ? ` · ${r.service_interest}` : ""}
                        {" · "}Referred {new Date(r.created_at).toLocaleDateString()}
                      </p>
                      <p className="mt-2 text-sm leading-relaxed text-[#17233b]">
                        {REFERRAL_STATUS_PUBLIC[status] ?? ""}
                      </p>
                      <p className="mt-2 text-sm text-[#17233b]">
                        Reward:{" "}
                        <strong>
                          {r.reward_amount != null
                            ? referralMoney(r.reward_amount) : "To be confirmed"}
                        </strong>{" "}
                        — {REWARD_STATUS_LABELS[reward] ?? reward}
                        {reward === "paid" && r.reward_paid_at
                          ? ` on ${new Date(r.reward_paid_at).toLocaleDateString()}` : ""}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <aside className="border border-[#d9dfe9] border-t-2 border-t-[#0A1F44] bg-white p-8">
            <h2 className="text-[1.4rem] font-bold text-[#0A1F44]">Share your link</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#5b6a84]">
              Anyone who submits through this link is credited to you
              automatically. For a property seller you earn $500 when
              their deal closes and funds, subject to the{" "}
              <Link href="/referral-terms" className="font-semibold text-[#15803d] underline">
                referral terms
              </Link>.
            </p>
            <p className="mt-4 break-all border border-[#d9dfe9] bg-[#f6f8fb] p-3 text-sm text-[#17233b]">
              {shareUrl}
            </p>
            <p className="mt-4 text-sm leading-relaxed text-[#5b6a84]">
              Keep this status page link private — it shows your
              referrals and rewards. Questions? Email{" "}
              Contact@ivibezsolutions.com or call 302-468-7119.
            </p>
          </aside>
        </div>
      </section>
    </PublicShell>
  );
}
