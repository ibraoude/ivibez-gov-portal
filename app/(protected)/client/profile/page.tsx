"use client";

// Client profile: own photo, name, phone and contact address.
// Email, role and organization are read-only and never sent in the
// update payload (profiles RLS + guard trigger enforce own-row only).
// A client needs no organization; the optional company lives on
// /client/company and the team on /client/team.

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  input, Field, fmtDate,
} from "@/app/components/backoffice/shared";
import {
  Hero, Notice, ClientSectionNav, ClientPageShell, useClientPortal,
  teamRoleLabel, supabase, pageWrap, panel, panelTitle,
  btnGreenLg, btnOutline,
} from "@/app/components/backoffice/client-system";
import { ProfilePhotoUpload } from "@/app/components/backoffice/profile-photo";

export default function ClientProfilePage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [company, setCompany] = useState("");
  const [address1, setAddress1] = useState("");
  const [address2, setAddress2] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [country, setCountry] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    void (async () => {
      const { data: p } = await supabase.from("profiles")
        .select("full_name,first_name,last_name,phone,company,address_line1,address_line2,city,state,postal_code,country")
        .eq("id", profile.id).maybeSingle();
      if (cancelled) return;
      if (p) {
        const parts = (p.full_name ?? "").trim().split(/\s+/).filter(Boolean);
        setFirstName(p.first_name ?? parts[0] ?? "");
        setLastName(p.last_name ?? parts.slice(1).join(" ") ?? "");
        setPhone(p.phone ?? "");
        setCompany(p.company ?? "");
        setAddress1(p.address_line1 ?? "");
        setAddress2(p.address_line2 ?? "");
        setCity(p.city ?? "");
        setState(p.state ?? "");
        setPostalCode(p.postal_code ?? "");
        setCountry(p.country ?? "");
      }
      setLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [profile]);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || saving) return;
    setSaving(true); setError(""); setNotice("");
    const first = firstName.trim();
    const last = lastName.trim();
    const fields = {
      full_name: [first, last].filter(Boolean).join(" ") || null,
      first_name: first || null,
      last_name: last || null,
      phone: phone.trim() || null,
      company: company.trim() || null,
      address_line1: address1.trim() || null,
      address_line2: address2.trim() || null,
      city: city.trim() || null,
      state: state.trim() || null,
      postal_code: postalCode.trim() || null,
      country: country.trim() || null,
    };
    const { data, error: err } = await supabase.from("profiles")
      .update(fields).eq("id", profile.id).select("id");
    if (err) {
      setError(err.message);
    } else if (!data?.length) {
      const { error: insErr } = await supabase.from("profiles")
        .insert({ id: profile.id, email: profile.email, ...fields });
      if (insErr) setError(insErr.message);
      else setNotice("Profile saved.");
    } else {
      setNotice("Profile saved.");
    }
    setSaving(false);
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setNotice("");
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setChanging(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setChanging(false);
    if (err) setError(err.message);
    else {
      setPassword(""); setConfirm("");
      setNotice("Password changed.");
    }
  }

  const readOnly = `${input} min-h-11 bg-slate-50 text-slate-600`;

  return (
    <ClientPageShell loading={loading || !loaded} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My profile"
          sub={[
            profile?.displayName, profile?.email,
            scope?.company
              ? `${scope.company.name} · ${teamRoleLabel(scope.myTeamRole)}`
              : "Solo account — no company required",
          ].filter(Boolean).join(" · ")} />
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
          <form className={panel} onSubmit={saveProfile} aria-labelledby="profile-details">
            <h2 id="profile-details" className={panelTitle}>Contact details</h2>
            <div className="grid gap-x-5 sm:grid-cols-2">
              <Field label="First name">
                <input className={`${input} min-h-11`} autoComplete="given-name"
                  value={firstName} onChange={(e) => setFirstName(e.target.value)} />
              </Field>
              <Field label="Last name">
                <input className={`${input} min-h-11`} autoComplete="family-name"
                  value={lastName} onChange={(e) => setLastName(e.target.value)} />
              </Field>
              <Field label="Email" hint="Your sign-in email. Contact iVIbeZ to change it.">
                <input className={readOnly} value={profile?.email ?? ""} readOnly
                  autoComplete="email" />
              </Field>
              <Field label="Phone">
                <input type="tel" className={`${input} min-h-11`} autoComplete="tel"
                  value={phone} onChange={(e) => setPhone(e.target.value)} />
              </Field>
              <Field label="Company (display name)"
                hint="Shown on your requests and quotes. Manage the shared company workspace on the Company page.">
                <input className={`${input} min-h-11`} autoComplete="organization"
                  value={company} onChange={(e) => setCompany(e.target.value)} />
              </Field>
              <Field label="Account type">
                <input className={readOnly} readOnly
                  value={scope?.company
                    ? `Client · ${teamRoleLabel(scope.myTeamRole)} at ${scope.company.name}`
                    : "Client"} />
              </Field>
              <Field label="Address line 1">
                <input className={`${input} min-h-11`} autoComplete="address-line1"
                  value={address1} onChange={(e) => setAddress1(e.target.value)} />
              </Field>
              <Field label="Address line 2">
                <input className={`${input} min-h-11`} autoComplete="address-line2"
                  value={address2} onChange={(e) => setAddress2(e.target.value)} />
              </Field>
              <Field label="City">
                <input className={`${input} min-h-11`} autoComplete="address-level2"
                  value={city} onChange={(e) => setCity(e.target.value)} />
              </Field>
              <Field label="State">
                <input className={`${input} min-h-11`} autoComplete="address-level1"
                  value={state} onChange={(e) => setState(e.target.value)} />
              </Field>
              <Field label="ZIP / postal code">
                <input className={`${input} min-h-11`} autoComplete="postal-code"
                  value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />
              </Field>
              <Field label="Country">
                <input className={`${input} min-h-11`} autoComplete="country-name"
                  value={country} onChange={(e) => setCountry(e.target.value)} />
              </Field>
            </div>
            <button className={`${btnGreenLg} mt-5 w-full sm:w-auto`}
              type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save profile"}
            </button>
          </form>

          <div className="min-w-0 space-y-6">
            <section className={panel} aria-labelledby="profile-photo">
              <h2 id="profile-photo" className={panelTitle}>Profile photo</h2>
              <div className="mt-3">
                <ProfilePhotoUpload
                  name={[firstName, lastName].filter(Boolean).join(" ") || profile?.email} />
              </div>
            </section>

            <section className={panel} aria-labelledby="profile-company">
              <h2 id="profile-company" className={panelTitle}>Company &amp; team</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                {scope?.company
                  ? `${scope.company.name} · ${scope.members.length} team member(s) · you are ${teamRoleLabel(scope.myTeamRole)}.`
                  : "No company yet — that is fine. Add one when teammates should share your requests, contracts, quotes and invoices."}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link href="/client/company" className={btnOutline}>
                  {scope?.company ? "Company profile" : "Create company"}
                </Link>
                {scope?.company && (
                  <Link href="/client/team" className={btnOutline}>Team</Link>
                )}
                <Link href="/settings/notifications" className={btnOutline}>
                  Notification settings
                </Link>
              </div>
              {scope?.company?.created_at && (
                <p className="mt-3 text-xs text-slate-500">
                  Company since {fmtDate(scope.company.created_at)}
                </p>
              )}
            </section>

            <form className={panel} onSubmit={changePassword}
              aria-labelledby="profile-password">
              <h2 id="profile-password" className={panelTitle}>Change password</h2>
              <Field label="New password" hint="At least 8 characters.">
                <input type="password" className={`${input} min-h-11`}
                  autoComplete="new-password" value={password}
                  onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Field label="Confirm new password">
                <input type="password" className={`${input} min-h-11`}
                  autoComplete="new-password" value={confirm}
                  onChange={(e) => setConfirm(e.target.value)} />
              </Field>
              <button className={`${btnOutline} mt-5 w-full sm:w-auto`}
                type="submit" disabled={changing}>
                {changing ? "Changing…" : "Change password"}
              </button>
            </form>
          </div>
        </div>
      </div>
    </ClientPageShell>
  );
}
