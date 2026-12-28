"use client";

// My Profile — for every portal role (employee, contractor, member,
// client, vendor, manager, admin, owner, auditor, viewer). View/edit
// your OWN photo, name, phone, company and address/contact details.
// Email, role and organization are read-only here and are never sent in
// the update payload; profiles RLS restricts writes to your own row
// (managers/admins managing others use Team/Users), and the guard
// trigger in migration 0008 blocks self-service role/org/email changes
// even via direct API calls.

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import {
  input, label, btnPrimary, btnGhost, card, PageHeader, ErrorNote, Badge,
} from "@/app/components/backoffice/shared";
import { ProfilePhotoUpload } from "@/app/components/backoffice/profile-photo";

const supabase = createClient();

type Linked = { id: string; label: string; href: string };

export default function ProfileSettingsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string | null>(null);
  const [orgName, setOrgName] = useState<string | null>(null);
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
  const [countryCode, setCountryCode] = useState("");
  const [linked, setLinked] = useState<Linked[]>([]);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const { data } = await supabase.auth.getUser();
        if (!data.user) return;
        setUserId(data.user.id);
        setEmail(data.user.email ?? "");
        const { data: p } = await supabase
          .from("profiles")
          .select("full_name, first_name, last_name, phone, company, email, role, org_id, address_line1, address_line2, city, state, postal_code, country, country_code")
          .eq("id", data.user.id)
          .maybeSingle();
        if (p) {
          // Split full_name into first/last when the parts are empty.
          const nameParts = (p.full_name ?? "").trim().split(/\s+/).filter(Boolean);
          setFirstName(p.first_name ?? nameParts[0] ?? "");
          setLastName(p.last_name ?? nameParts.slice(1).join(" ") ?? "");
          setPhone(p.phone ?? "");
          setCompany(p.company ?? "");
          setAddress1(p.address_line1 ?? "");
          setAddress2(p.address_line2 ?? "");
          setCity(p.city ?? "");
          setState(p.state ?? "");
          setPostalCode(p.postal_code ?? "");
          setCountry(p.country ?? "");
          setCountryCode(p.country_code ?? "");
          if (p.email) setEmail(p.email);
          setRole(p.role ?? null);
          if (p.org_id) {
            const { data: org } = await supabase
              .from("organizations").select("name").eq("id", p.org_id).maybeSingle();
            setOrgName((org as { name?: string } | null)?.name ?? null);
          }
        }
        // Linked employee/contractor records (RLS-gated, own row only
        // for non-managers) so each People role can jump to its record.
        const [emp, con] = await Promise.all([
          supabase.from("employees").select("id, employment_type")
            .eq("profile_id", data.user.id).maybeSingle(),
          supabase.from("contractors").select("id, company_name")
            .eq("profile_id", data.user.id).maybeSingle(),
        ]);
        const links: Linked[] = [];
        if (emp.data) {
          links.push({
            id: `emp-${emp.data.id}`,
            label: `My employee record (${emp.data.employment_type})`,
            href: `/employees/${emp.data.id}`,
          });
          links.push({ id: "my-work", label: "My Work / timesheet", href: "/my-work" });
        }
        if (con.data) {
          links.push({
            id: `con-${con.data.id}`,
            label: `My contractor record (${con.data.company_name})`,
            href: `/contractors/${con.data.id}`,
          });
        }
        setLinked(links);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!userId) return;
    setSaving(true);
    setError("");
    setNotice("");
    const first = firstName.trim();
    const last = lastName.trim();
    const name = [first, last].filter(Boolean).join(" ");
    // Own contact fields only — email/role/org_id are never in the payload.
    const fields = {
      full_name: name || null,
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
      country_code: countryCode.trim().toUpperCase() || null,
    };
    const { data, error: err } = await supabase
      .from("profiles")
      .update(fields)
      .eq("id", userId)
      .select("id");
    if (err) {
      setError(err.message);
    } else if (!data || data.length === 0) {
      // No profile row yet — create own row (role/org left to defaults).
      const { error: insErr } = await supabase
        .from("profiles")
        .insert({ id: userId, email: email || null, ...fields });
      if (insErr) setError(insErr.message);
      else setNotice("Profile saved.");
    } else {
      setNotice("Profile saved.");
    }
    setSaving(false);
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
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
      setPassword("");
      setConfirm("");
      setNotice("Password changed.");
    }
  }

  async function logout() {
    try {
      await supabase.auth.signOut();
    } catch {}
    document.location = "/login";
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  const readOnlyInput = `${input} bg-slate-50 text-slate-600`;

  return (
    <div className="mx-auto min-w-0 max-w-2xl">
      <PageHeader
        title="My Profile"
        sub="Your photo and contact details. Only you can edit this profile."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      <div className={`${card} mb-6`}>
        <h2 className="mb-4 text-lg font-bold text-[#0a1f44]">Profile photo</h2>
        <ProfilePhotoUpload name={[firstName, lastName].filter(Boolean).join(" ") || email} />
        {linked.length > 0 && (
          <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-sm">
            {linked.map((l) => (
              <Link
                key={l.id}
                href={l.href}
                className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline"
              >
                {l.label} →
              </Link>
            ))}
          </p>
        )}
      </div>

      <form onSubmit={saveProfile} className={`${card} mb-6`}>
        <h2 className="text-lg font-bold text-[#0a1f44]">Profile details</h2>

        <fieldset className="mt-2">
          <legend className="text-sm font-semibold text-[#0a1f44]">
            Account (read-only)
          </legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-email" className={label}>Email</label>
              <input
                id="profile-email" type="email" readOnly aria-readonly="true"
                className={readOnlyInput} value={email}
              />
            </div>
            <div>
              <label htmlFor="profile-role" className={label}>Role</label>
              <input
                id="profile-role" readOnly aria-readonly="true"
                className={`${readOnlyInput} capitalize`} value={role ?? "—"}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="profile-org" className={label}>Organization</label>
              <input
                id="profile-org" readOnly aria-readonly="true"
                className={readOnlyInput} value={orgName ?? "No organization yet"}
              />
            </div>
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            {role && <Badge text={role} />}
            Email, role and organization are managed by an admin — contact
            your organization admin to change them.
          </p>
        </fieldset>

        <fieldset className="mt-6">
          <legend className="text-sm font-semibold text-[#0a1f44]">Contact</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-first-name" className={label}>First name</label>
              <input
                id="profile-first-name" name="first_name" autoComplete="given-name"
                className={input} value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="profile-last-name" className={label}>Last name</label>
              <input
                id="profile-last-name" name="last_name" autoComplete="family-name"
                className={input} value={lastName}
                onChange={(e) => setLastName(e.target.value)}
              />
            </div>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Shown across the portal as your full name
            {[firstName, lastName].filter(Boolean).join(" ")
              ? `: ${[firstName, lastName].filter(Boolean).join(" ")}`
              : ""}.
          </p>
          <div className="grid gap-x-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-phone" className={label}>Phone</label>
              <input
                id="profile-phone" name="phone" type="tel" autoComplete="tel"
                className={input} value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="profile-company" className={label}>Company</label>
              <input
                id="profile-company" name="company" autoComplete="organization"
                className={input} value={company}
                onChange={(e) => setCompany(e.target.value)}
              />
            </div>
          </div>
        </fieldset>

        <fieldset className="mt-6">
          <legend className="text-sm font-semibold text-[#0a1f44]">Address</legend>
          <label htmlFor="profile-address1" className={label}>Address line 1</label>
          <input
            id="profile-address1" name="address_line1" autoComplete="address-line1"
            className={input} value={address1}
            onChange={(e) => setAddress1(e.target.value)}
          />
          <label htmlFor="profile-address2" className={label}>Address line 2</label>
          <input
            id="profile-address2" name="address_line2" autoComplete="address-line2"
            className={input} value={address2}
            onChange={(e) => setAddress2(e.target.value)}
          />
          <div className="grid gap-x-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-city" className={label}>City</label>
              <input
                id="profile-city" name="city" autoComplete="address-level2"
                className={input} value={city}
                onChange={(e) => setCity(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="profile-state" className={label}>State / Province</label>
              <input
                id="profile-state" name="state" autoComplete="address-level1"
                className={input} value={state}
                onChange={(e) => setState(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="profile-postal" className={label}>Postal code</label>
              <input
                id="profile-postal" name="postal_code" autoComplete="postal-code"
                className={input} value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="profile-country" className={label}>Country</label>
              <input
                id="profile-country" name="country" autoComplete="country-name"
                className={input} value={country}
                onChange={(e) => setCountry(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="profile-country-code" className={label}>Country code</label>
              <input
                id="profile-country-code" name="country_code" autoComplete="country"
                maxLength={2} placeholder="US"
                className={input} value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
              />
            </div>
          </div>
        </fieldset>

        <button
          type="submit" disabled={saving} aria-busy={saving || undefined}
          className={`${btnPrimary} mt-5 min-h-11 w-full sm:w-auto`}
        >
          {saving ? "Saving…" : "Save profile"}
        </button>
      </form>

      <form onSubmit={changePassword} className={`${card} mb-6`}>
        <h2 className="text-lg font-bold text-[#0a1f44]">Change password</h2>
        <label htmlFor="profile-password" className={label}>New password</label>
        <input
          id="profile-password" name="new_password" type="password"
          autoComplete="new-password" className={input} value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <label htmlFor="profile-password-confirm" className={label}>Confirm new password</label>
        <input
          id="profile-password-confirm" name="confirm_password" type="password"
          autoComplete="new-password" className={input} value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <button type="submit" disabled={changing} className={`${btnPrimary} mt-5 min-h-11`}>
          {changing ? "Changing…" : "Change password"}
        </button>
      </form>

      <div className={card}>
        <h2 className="text-lg font-bold text-[#0a1f44]">Sign out</h2>
        <p className="mt-1 text-sm text-slate-500">End this session on this device.</p>
        <button type="button" onClick={logout} className={`${btnGhost} mt-4 min-h-11`}>
          Sign out
        </button>
      </div>
    </div>
  );
}
