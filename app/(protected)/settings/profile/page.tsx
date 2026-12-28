"use client";

// Own profile settings: name / phone / company, password change, sign out.
// Only ever touches the signed-in user's own profiles row (RLS enforces).

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  input, label, btnPrimary, btnGhost, card, PageHeader, ErrorNote,
} from "@/app/components/backoffice/shared";

const supabase = createClient();

export default function ProfileSettingsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string | null>(null);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [company, setCompany] = useState("");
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
          .select("full_name, first_name, last_name, phone, company, email, role")
          .eq("id", data.user.id)
          .maybeSingle();
        if (p) {
          setFullName(
            p.full_name ??
              [p.first_name, p.last_name].filter(Boolean).join(" ") ??
              ""
          );
          setPhone(p.phone ?? "");
          setCompany(p.company ?? "");
          if (p.email) setEmail(p.email);
          setRole(p.role ?? null);
        }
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
    const name = fullName.trim();
    const [first, ...rest] = name.split(/\s+/).filter(Boolean);
    const fields = {
      full_name: name || null,
      first_name: first ?? null,
      last_name: rest.join(" ") || null,
      phone: phone.trim() || null,
      company: company.trim() || null,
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

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="My Profile"
        sub={email ? `${email}${role ? ` · ${role}` : ""}` : undefined}
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      <form onSubmit={saveProfile} className={`${card} mb-6`}>
        <h2 className="text-lg font-bold text-[#0a1f44]">Profile details</h2>
        <label htmlFor="profile-name" className={label}>Full name</label>
        <input
          id="profile-name" name="full_name" autoComplete="name"
          className={input} value={fullName}
          onChange={(e) => setFullName(e.target.value)}
        />
        <label htmlFor="profile-phone" className={label}>Phone</label>
        <input
          id="profile-phone" name="phone" type="tel" autoComplete="tel"
          className={input} value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <label htmlFor="profile-company" className={label}>Company</label>
        <input
          id="profile-company" name="company" autoComplete="organization"
          className={input} value={company}
          onChange={(e) => setCompany(e.target.value)}
        />
        <button type="submit" disabled={saving} className={`${btnPrimary} mt-5 min-h-11`}>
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
