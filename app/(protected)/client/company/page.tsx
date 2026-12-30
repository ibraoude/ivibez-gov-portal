"use client";

// Client company (optional): a client never needs an organization or
// a company to use the portal. Creating one lets teammates share
// requests, contracts, quotes, invoices and documents under scoped
// roles (/client/team). Before migration 0039 the page still saves
// the display company name on the profile and explains that the
// shared workspace unlocks with the database update.

import { useEffect, useState } from "react";
import Link from "next/link";
import { input, Badge, Field, fmtDate } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell, useClientPortal,
  saveClientCompany, teamRoleLabel, supabase, pageWrap, panel, panelTitle,
  btnGreenLg, btnOutline, type CompanyForm,
} from "@/app/components/backoffice/client-system";

const EMPTY: CompanyForm = {
  name: "", legal_name: "", website: "", phone: "", email: "",
  address_line1: "", address_line2: "", city: "", state: "",
  postal_code: "", industry: "",
};

export default function ClientCompanyPage() {
  const { profile, scope, loading, isContractor, reloadScope } = useClientPortal();
  const [form, setForm] = useState<CompanyForm>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const company = scope?.company ?? null;
  const available = scope?.companyAvailable ?? false;
  const canEdit = !company || (scope?.canManageCompany ?? false);

  useEffect(() => {
    if (company) {
      setForm({
        name: company.name, legal_name: company.legal_name ?? "",
        website: company.website ?? "", phone: company.phone ?? "",
        email: company.email ?? "",
        address_line1: company.address_line1 ?? "",
        address_line2: company.address_line2 ?? "",
        city: company.city ?? "", state: company.state ?? "",
        postal_code: company.postal_code ?? "",
        industry: company.industry ?? "",
      });
    } else if (profile) {
      // Prefill from the profile display company, if any.
      void supabase.from("profiles").select("company,phone")
        .eq("id", profile.id).maybeSingle()
        .then(({ data }) => {
          setForm((f) => ({
            ...f,
            name: f.name || data?.company || "",
            phone: f.phone || data?.phone || "",
            email: f.email || profile.email || "",
          }));
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id, profile?.id]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || busy) return;
    if (!form.name.trim()) {
      setError("Your company name is required.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      if (!available) {
        // Pre-0039 fallback: keep the display name on the profile so
        // requests/quotes carry it; the shared workspace comes later.
        const { error: err } = await supabase.from("profiles")
          .update({ company: form.name.trim(), phone: form.phone.trim() || null })
          .eq("id", profile.id).select("id");
        if (err) setError(err.message);
        else setNotice(
          "Company name saved on your profile. The shared company " +
          "workspace and team invites unlock after the next database " +
          "update — your portal works fully without it meanwhile.");
        return;
      }
      const result = await saveClientCompany(profile, company, form);
      if (result.error) {
        setError(result.error);
        return;
      }
      // Keep the profile display name in step.
      await supabase.from("profiles")
        .update({ company: form.name.trim() }).eq("id", profile.id);
      setNotice(company
        ? "Company profile saved."
        : "Company created. Invite your team next so they can share your requests, contracts and billing.");
      await reloadScope();
    } finally {
      setBusy(false);
    }
  }

  const set = (key: keyof CompanyForm) =>
    (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm({ ...form, [key]: e.target.value });

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal"
          title={company ? company.name : "My company (optional)"}
          sub={company
            ? `Shared workspace for your team · you are ${teamRoleLabel(scope?.myTeamRole)}`
            : "You do not need a company to use this portal. Add one when teammates should share your requests, contracts, quotes and invoices."}
          actions={company
            ? <Link href="/client/team" className={btnGreenLg}>Manage team</Link>
            : undefined}>
          {company && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge text={teamRoleLabel(scope?.myTeamRole)} />
              <span className="inline-flex items-center rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold text-white">
                {scope?.members.length ?? 1} team member(s)
              </span>
              {company.created_at && (
                <span className="inline-flex items-center rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold text-white">
                  Since {fmtDate(company.created_at)}
                </span>
              )}
            </div>
          )}
        </Hero>
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}
        {!available && (
          <Notice kind="info">
            The shared company workspace is not enabled in this database
            yet (update 0039 pending). You can still save your company
            name below — everything else in your portal works as a solo
            account, no organization required.
          </Notice>
        )}
        {company && !canEdit && (
          <Notice kind="info">
            You are a {teamRoleLabel(scope?.myTeamRole)} in this company,
            so the company profile is read-only for you. The principal
            or a team lead can edit it.
          </Notice>
        )}

        {company && (
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Company summary">
            <Kpi label="Team members" value={scope?.members.length ?? 1} href="/client/team" />
            <Kpi label="Your role" value={teamRoleLabel(scope?.myTeamRole)} />
            <Kpi label="Requests" value="Shared" hint="Company requests" href="/client/requests" />
            <Kpi label="Billing" value="Shared" hint="Quotes & invoices" href="/client/invoices" />
          </div>
        )}

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
          <form className={panel} onSubmit={save} aria-labelledby="company-details">
            <h2 id="company-details" className={panelTitle}>
              {company ? "Company profile" : "Create your company"}
            </h2>
            <fieldset disabled={!canEdit} className="min-w-0">
              <div className="grid gap-x-5 sm:grid-cols-2">
                <Field label="Company name" required>
                  <input className={`${input} min-h-11`} autoComplete="organization"
                    value={form.name} onChange={set("name")}
                    placeholder="e.g. Acme Property Group" />
                </Field>
                <Field label="Legal name (if different)">
                  <input className={`${input} min-h-11`} value={form.legal_name}
                    onChange={set("legal_name")} />
                </Field>
                <Field label="Website">
                  <input type="url" className={`${input} min-h-11`} autoComplete="url"
                    placeholder="https://…" value={form.website}
                    onChange={set("website")} />
                </Field>
                <Field label="Industry">
                  <input className={`${input} min-h-11`} value={form.industry}
                    placeholder="Property management, healthcare, education…"
                    onChange={set("industry")} />
                </Field>
                <Field label="Company phone">
                  <input type="tel" className={`${input} min-h-11`} autoComplete="tel"
                    value={form.phone} onChange={set("phone")} />
                </Field>
                <Field label="Company / billing email">
                  <input type="email" className={`${input} min-h-11`} autoComplete="email"
                    value={form.email} onChange={set("email")} />
                </Field>
                <Field label="Address line 1">
                  <input className={`${input} min-h-11`} autoComplete="address-line1"
                    value={form.address_line1} onChange={set("address_line1")} />
                </Field>
                <Field label="Address line 2">
                  <input className={`${input} min-h-11`} autoComplete="address-line2"
                    value={form.address_line2} onChange={set("address_line2")} />
                </Field>
                <Field label="City">
                  <input className={`${input} min-h-11`} autoComplete="address-level2"
                    value={form.city} onChange={set("city")} />
                </Field>
                <Field label="State">
                  <input className={`${input} min-h-11`} autoComplete="address-level1"
                    value={form.state} onChange={set("state")} />
                </Field>
                <Field label="ZIP / postal code">
                  <input className={`${input} min-h-11`} autoComplete="postal-code"
                    value={form.postal_code} onChange={set("postal_code")} />
                </Field>
              </div>
            </fieldset>
            {canEdit && (
              <button className={`${btnGreenLg} mt-5 w-full sm:w-auto`}
                type="submit" disabled={busy}>
                {busy ? "Saving…"
                  : company ? "Save company profile"
                  : available ? "Create company" : "Save company name"}
              </button>
            )}
          </form>

          <section className={panel} aria-labelledby="company-why">
            <h2 id="company-why" className={panelTitle}>What a company gives you</h2>
            <ul className="mt-3 space-y-3 text-sm leading-relaxed text-slate-600">
              <li><strong className="text-[#0a1f44]">Shared records.</strong>{" "}
                Teammates see the same requests, contracts, progress
                reports, quotes, invoices and documents.</li>
              <li><strong className="text-[#0a1f44]">Scoped roles.</strong>{" "}
                Team lead, team member, billing, or read-only viewer —
                never staff access, never another company&apos;s records.</li>
              <li><strong className="text-[#0a1f44]">Still optional.</strong>{" "}
                Solo clients keep full access to their own records with
                no company and no organization.</li>
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/client/team" className={btnOutline}>Team &amp; invites</Link>
              <Link href="/client/profile" className={btnOutline}>My profile</Link>
            </div>
          </section>
        </div>
      </div>
    </ClientPageShell>
  );
}
