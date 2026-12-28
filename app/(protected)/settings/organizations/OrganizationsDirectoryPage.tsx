
'use client';

import { useEffect, useRef, useState } from 'react';
import type { Database, TablesInsert, TablesUpdate } from '@/types/database';
import { setOptions, importLibrary } from '@googlemaps/js-api-loader';
import { createClient } from '@/lib/supabase/client';
import { getPermissions, Role } from '@/lib/permissions/roles';
import {
  LOGO_ACCEPT, uploadOrgLogo, validateLogoFile,
} from '@/app/components/backoffice/logo-upload';

import {
  Building2,
  Image as ImageIcon,
  Upload,
  Globe2,
  CheckCircle2,
  AlertTriangle,
  Shield,
  Plus,
  Copy,
  Send,
  Search,
} from 'lucide-react';

/* =========================================================
   Types driven by Supabase schema
   ========================================================= */

type Organization = Database['public']['Tables']['organizations']['Row'];
type OrgInsert = TablesInsert<'organizations'>;
type OrgUpdate = TablesUpdate<'organizations'>;

type ProfileLite = {
  id: string;
  org_id: string;
  role: Role | null;
};

// Global admin membership row
type AdminUser = { user_id: string };

/**
 * UI form model (strings only) — decoupled from DB nullability.
 * You can initialize and bind inputs without juggling nulls/undefined.
 */
type OrgForm = {
  name: string;
  legal_name: string;
  email: string;
  phone: string;
  website: string;
  agency_type: string;
  gov_domain: string;
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
};

/* =========================================================
   Helpers
   ========================================================= */

// For NULLable text columns: return trimmed string or null if empty/missing
function toNull(v?: string | null): string | null {
  const t = v?.trim();
  return t && t.length > 0 ? t : null;
}

// For NOT NULL text columns: always return a string ('' allowed)
function toStr(v?: string | null): string {
  return (v ?? '').trim();
}

// Build invite URL like https://your-app.com/signup?org_id=...
function buildInviteUrl(orgId: string) {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://your-app.example.com'; // fallback for SSR/pre-render
  const url = new URL('/signup', origin);
  url.searchParams.set('org_id', orgId);
  return url.toString();
}

/* =========================================================
   Page
   ========================================================= */

export default function OrganizationsDirectoryPage() {
  const supabase = createClient();

  // Auth / profile
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileLite | null>(null);

  // Global admin flag (from admin_users table)
  const [isGlobalAdmin, setIsGlobalAdmin] = useState<boolean>(false);

  // Organizations list (left table)
  const [orgList, setOrgList] = useState<Organization[]>([]);
  const [search, setSearch] = useState('');

  // Selection & creation modes for details panel (right)
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);

  // Loaded organization details + editable draft
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [draft, setDraft] = useState<Organization | null>(null);
  // Pending logo: previewed locally, uploaded on Save changes (not before).
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);

  // Create form (strings-only)
  const [newOrg, setNewOrg] = useState<OrgForm>({
    name: '',
    legal_name: '',
    email: '',
    phone: '',
    website: '',
    agency_type: '',
    gov_domain: '',
    address_line1: '',
    address_line2: '',
    city: '',
    state: '',
    postal_code: '',
    country: '',
  });

  // Invite
  const [inviteEmail, setInviteEmail] = useState<string>('');

  // UI state
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Refs for Google Places (create form + edit form) and logo file input
  const createAddressRef = useRef<HTMLInputElement | null>(null);
  const editAddressRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Permissions: global admin OR org admins/super_admins can edit own org
  const permissions = getPermissions(profile?.role ?? null);
  const canEdit =
    isGlobalAdmin ||
    (permissions?.manageOrganization && organization && profile && organization.id === profile.org_id);

  /* =========================================================
     Data loading
     ========================================================= */

  async function loadAllOrgsForGlobalAdmin() {
    const { data, error } = await supabase.from('organizations').select('*').order('name', { ascending: true });
    if (error) {
      setMessage({ type: 'error', text: error.message });
      return;
    }
    setOrgList((data ?? []) as Organization[]);
  }

  async function loadSingleOrg(orgId: string) {
    const { data, error } = await supabase.from('organizations').select('*').eq('id', orgId).maybeSingle();
    if (error) {
      setMessage({ type: 'error', text: error.message || 'Failed to load organization.' });
      return;
    }
    if (data) {
      setOrganization(data as Organization);
      setDraft(data as Organization);
    } else {
      setOrganization(null);
      setDraft(null);
    }
  }

  // Boot: auth → admin_users → profile → org list
  useEffect(() => {
    (async () => {
      setLoading(true);
      setMessage(null);
      try {
        // Auth
        const { data: sessionData } = await supabase.auth.getSession();
        const session = sessionData.session;

        if (!session) {
          setLoading(false);
          return;
        }

        const user = session.user;

        if (!user) {
          setMessage({ type: 'error', text: 'You must be signed in to view organizations.' });
          setLoading(false);
          return;
        }
        setCurrentUserId(user.id);

        // Global admin check
        const { data } = await supabase
          .from('admin_users')
          .select('user_id')
          .eq('user_id', user.id)
          .maybeSingle();

        const adminRow = data as AdminUser | null;
        setIsGlobalAdmin(!!adminRow);

        // Profile (org & role)
        const { data: p, error: pErr } = await supabase
          .from('profiles')
          .select('id, org_id, role')
          .eq('id', user.id)
          .maybeSingle();

        if (pErr || !p) {
          setMessage({ type: 'error', text: 'Could not load your profile.' });
          setLoading(false);
          return;
        }
        setProfile(p as ProfileLite);

        if (!p.org_id && !adminRow) {
          setCreating(true);
        }

        // Org list
        if (!!adminRow) {
          await loadAllOrgsForGlobalAdmin();
        } else {
          // non-global: only own org in the table
          const { data: ownOrg, error: orgErr } = await supabase
            .from('organizations')
            .select('*')
            .eq('id', (p as ProfileLite).org_id)
            .maybeSingle();

          if (orgErr) setMessage({ type: 'error', text: orgErr.message });
          setOrgList(ownOrg ? [ownOrg as Organization] : []);
        }

        // NOTE: details panel is empty until user clicks a row
      } catch (e) {
        console.error(e);
        setMessage({ type: 'error', text: 'Unexpected error loading organizations.' });
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load details on selection
  useEffect(() => {
    setLogoFile(null);
    setLogoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!selectedOrgId) {
      setOrganization(null);
      setDraft(null);
      return;
    }
    loadSingleOrg(selectedOrgId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOrgId]);

  /* =========================================================
     Google Places Autocomplete (create & edit address line 1)
     ========================================================= */
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    if (!key) {
      console.warn('Missing NEXT_PUBLIC_GOOGLE_MAPS_API_KEY');
      return;
    }

    const cleanups: Array<() => void> = [];
    let cancelled = false;

    (async () => {
      try {
        setOptions({ key, v: 'weekly' });

        const placesLib = await importLibrary('places');
        const { Autocomplete } = placesLib as google.maps.PlacesLibrary;

        const read = (type: string, comps: google.maps.GeocoderAddressComponent[], short = false) => {
          const f = comps.find((c) => c.types.includes(type));
          return f ? (short ? f.short_name : f.long_name) : '';
        };

        const bind = (
          el: HTMLInputElement,
          apply: (parts: {
            address_line1: string;
            city: string;
            state: string;
            postal_code: string;
            country: string;
          }) => void
        ) => {
          const ac = new Autocomplete(el, {
            fields: ['address_components'],
            types: ['address'],
            // componentRestrictions: { country: ['us'] }, // optional
          });

          const listener = ac.addListener('place_changed', () => {
            const place = ac.getPlace();
            const comps = (place?.address_components || []) as google.maps.GeocoderAddressComponent[];
            const streetNumber = read('street_number', comps);
            const route = read('route', comps);

            apply({
              address_line1: `${streetNumber} ${route}`.trim(),
              city: read('locality', comps) || read('postal_town', comps),
              state: read('administrative_area_level_1', comps, true),
              postal_code: read('postal_code', comps),
              country: read('country', comps, true), // ISO
            });
          });

          return () => {
            try {
              listener.remove();
            } catch {
              /* noop */
            }
          };
        };

        if (cancelled) return;

        // CREATE
        if (
          createAddressRef.current &&
          !createAddressRef.current.readOnly &&
          !createAddressRef.current.disabled
        ) {
          cleanups.push(bind(createAddressRef.current, (parts) => setNewOrg((p) => ({ ...p, ...parts }))));
        }

        // EDIT
        if (
          editAddressRef.current &&
          !editAddressRef.current.readOnly &&
          !editAddressRef.current.disabled
        ) {
          cleanups.push(
            bind(editAddressRef.current, (parts) =>
              setDraft((p) => (p ? ({ ...p, ...parts } as Organization) : p))
            )
          );
        }
      } catch (err) {
        console.error('Google Places init failed', err);
      }
    })();

    return () => {
      cancelled = true;
      cleanups.forEach((fn) => fn());
    };
    // Keep deps minimal; .current values allow rebind when inputs mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* =========================================================
     Actions
     ========================================================= */

  // Save (update)
  async function saveOrganization() {
    if (!organization || !draft) return;
    if (!canEdit) {
      setMessage({ type: 'error', text: 'You do not have permission to update this organization.' });
      return;
    }

    setSaving(true);
    setMessage(null);

    // Pending logo uploads first, to the public 'org-logos' bucket
    // (migration 0008); its URL is saved below. If the upload fails,
    // nothing is saved and the preview stays so the user can retry —
    // previously the upload error was vague and Save silently dropped
    // logo_url from the payload, so logos never persisted.
    let logoUrl = draft.logo_url ?? null;
    if (logoFile) {
      const { url, error: logoError } = await uploadOrgLogo(supabase, organization.id, logoFile);
      if (logoError || !url) {
        setSaving(false);
        setMessage({ type: 'error', text: logoError ?? 'Logo upload failed. Nothing was saved.' });
        return;
      }
      logoUrl = url;
    }

    const payload: OrgUpdate = {
      logo_url: logoUrl,
      // NOT NULL text → string
      name: toStr(draft.name),
      email: toStr(draft.email),
      city: toStr(draft.city),
      country: toStr(draft.country),

      // NULLable text → string | null
      legal_name: toNull(draft.legal_name),
      agency_type: toNull(draft.agency_type),
      gov_domain: toNull(draft.gov_domain),
      website: toNull(draft.website),
      phone: toNull(draft.phone),
      address_line1: toNull(draft.address_line1),
      address_line2: toNull(draft.address_line2),
      state: toNull(draft.state),
      postal_code: toNull(draft.postal_code),

      // Booleans
      allow_self_registration: draft.allow_self_registration ?? false,
      require_admin_approval: draft.require_admin_approval ?? true,

      // updated_at: DB trigger can handle this; keep or remove as you prefer
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase.from('organizations').update(payload).eq('id', organization.id);
    setSaving(false);

    if (error) {
      console.error('org update error', error);
      setMessage({ type: 'error', text: error.message || 'Failed to save organization.' });
      return;
    }

    setOrganization({ ...organization, ...payload } as Organization);
    setDraft((d) => (d ? ({ ...d, ...payload } as Organization) : d));
    setLogoFile(null);
    setLogoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
    setMessage({ type: 'success', text: 'Organization updated successfully.' });

    // reflect updated values in table
    setOrgList((rows) =>
      rows.map((o) => (o.id === organization.id ? ({ ...o, ...payload } as Organization) : o))
    );
  }

  // Create organization
  async function createOrganization() {
    if (!currentUserId) {
      setMessage({ type: 'error', text: 'You must be signed in.' });
      return;
    }

    if (!newOrg.name.trim()) {
      setMessage({ type: 'error', text: 'Organization name is required.' });
      return;
    }

    if (profile?.org_id) {
      setMessage({
        type: 'error',
        text: 'You already belong to an organization.',
      });
      return;
    }

    const payload: OrgInsert = {
      // Required per schema
      name: toStr(newOrg.name),
      created_by: currentUserId,

      // NOT NULL text
      email: toStr(newOrg.email),
      city: toStr(newOrg.city),
      country: toStr(newOrg.country),

      // NULLable text
      legal_name: toNull(newOrg.legal_name),
      agency_type: toNull(newOrg.agency_type),
      gov_domain: toNull(newOrg.gov_domain),
      website: toNull(newOrg.website),
      phone: toNull(newOrg.phone),
      address_line1: toNull(newOrg.address_line1),
      address_line2: toNull(newOrg.address_line2),
      state: toNull(newOrg.state),
      postal_code: toNull(newOrg.postal_code),

      // Booleans: you have defaults in DB; you can omit them to use defaults,
      // or set explicitly if you want to enforce UI defaults:
      allow_self_registration: false,
      require_admin_approval: true,

      // Timestamps: created_at has default; updated_at has default + trigger on update.
      // Omit on INSERT unless you want to override.
      // updated_at: new Date().toISOString(),
    };

    setSaving(true);

    // 1️⃣ Create organization
    const { data, error } = await supabase
      .from('organizations')
      .insert([payload]) // array form works across client versions
      .select()
      .single();

    if (error || !data) {
      setSaving(false);
      setMessage({ type: 'error', text: error?.message || 'Failed to create organization.' });
      return;
    }

    // 2️⃣ Attach user to organization
    const { error: profileError } = await supabase
      .from('profiles')
      .update({
        org_id: data.id,
        role: 'owner',
      })
      .eq('id', currentUserId);

    if (profileError) {
      setSaving(false);
      setMessage({
        type: 'error',
        text: 'Organization created but profile could not be attached.',
      });
      return;
    }

    // 3️⃣ Update local state
    setProfile((prev) => (prev ? { ...prev, org_id: data.id, role: 'owner' } : prev));
    setOrgList([data as Organization]);
    setSelectedOrgId(data.id);
    setCreating(false);

    setNewOrg({
      name: '',
      legal_name: '',
      email: '',
      phone: '',
      website: '',
      agency_type: '',
      gov_domain: '',
      address_line1: '',
      address_line2: '',
      city: '',
      state: '',
      postal_code: '',
      country: '',
    });

    setSaving(false);
    setMessage({
      type: 'success',
      text: 'Organization created successfully.',
    });
  }

  // Logo: validate + preview locally; the file uploads to the public
  // 'org-logos' bucket when Save changes runs (see saveOrganization),
  // and the public URL is saved to organizations.logo_url there.
  function onLogoSelected(file?: File | null) {
    if (!draft) return;
    if (logoPreview) URL.revokeObjectURL(logoPreview);
    if (!file) {
      setLogoFile(null);
      setLogoPreview(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const validationError = validateLogoFile(file);
    if (validationError) {
      setLogoFile(null);
      setLogoPreview(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setMessage({ type: 'error', text: validationError });
      return;
    }
    setLogoFile(file);
    setLogoPreview(URL.createObjectURL(file));
    setMessage({
      type: 'success',
      text: 'Logo preview ready. Click Save changes to upload and save it.',
    });
  }

  function onRemoveLogo() {
    onLogoSelected(null);
    // Clears the saved logo on the next Save changes.
    setDraft((prev) => (prev ? { ...prev, logo_url: null } : prev));
    setMessage({
      type: 'success',
      text: 'Logo will be removed when you click Save changes.',
    });
  }

  // Invite link copy
  function copyInviteLink() {
    if (!organization) return;
    const url = buildInviteUrl(organization.id);
    navigator.clipboard
      .writeText(url)
      .then(() => setMessage({ type: 'success', text: 'Invite link copied to clipboard.' }))
      .catch(() => setMessage({ type: 'error', text: 'Could not copy link.' }));
  }

  /* =========================================================
     Derived: filtered rows
     ========================================================= */
  const q = search.trim().toLowerCase();

  const filteredRows = !q
    ? orgList
    : orgList.filter((o) => {
        const name = (o.name ?? '').toLowerCase();
        const domain = (o.gov_domain ?? '').toLowerCase();
        const website = (o.website ?? '').toLowerCase();
        const city = (o.city ?? '').toLowerCase();
        const state = (o.state ?? '').toLowerCase();

        return (
          name.includes(q) ||
          domain.includes(q) ||
          website.includes(q) ||
          city.includes(q) ||
          state.includes(q)
        );
      });

  /* =========================================================
     Render
     ========================================================= */

  if (loading) return <div className="p-10 text-gray-500">Loading organizations…</div>;

  return (
    <div className="space-y-6">
      {/* HEADER */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Building2 className="h-6 w-6 text-slate-700" />
          <h1 className="text-3xl font-bold tracking-tight">Organizations</h1>
        </div>
        {!canEdit && (
          <div className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-1.5 text-xs text-gray-700">
            <Shield className="h-4 w-4" /> Some content may be read-only
          </div>
        )}
      </div>

      {/* GLOBAL MESSAGE */}
      {message && (
        <div
          role={message.type === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
            message.type === 'success'
              ? 'border-green-200 bg-green-50 text-green-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle2 className="h-5 w-5 mt-0.5" />
          ) : (
            <AlertTriangle className="h-5 w-5 mt-0.5" />
          )}
          <div>{message.text}</div>
        </div>
      )}

      {/* LAYOUT: TABLE (left) + DETAILS/CREATE (right) */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* LEFT: Organizations table */}
        <section className="lg:col-span-5 rounded-2xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="text-sm font-semibold">Organizations</div>
            <div className="flex items-center gap-2">
              <div className="relative w-56">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-gray-500" />
                <input aria-label="Search name, domain, city, state"
                  className="w-full rounded-lg border pl-8 pr-3 py-2 text-sm"
                  placeholder="Search name, domain, city, state"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              {isGlobalAdmin && (
                <button
                  onClick={() => {
                    setCreating(true);
                    setSelectedOrgId(null);
                    setOrganization(null);
                    setDraft(null);
                    setMessage(null);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-gray-500 px-3 py-2 text-sm shadow-sm hover:bg-gray-50"
                >
                  <Plus className="h-4 w-4" /> New
                </button>
              )}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border">
            <table className="min-w-full divide-y divide-gray-200"><caption className="sr-only">Organizations table</caption>
              <thead className="bg-gray-50">
                <tr>
                  <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-600">Name</th>
                  <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-600">Website / Domain</th>
                  <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-600">City</th>
                  <th scope="col" className="px-4 py-2 text-left text-xs font-semibold text-gray-600">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {filteredRows.map((o) => {
                  const isActive = o.id === selectedOrgId;
                  return (
                    <tr
                      key={o.id}
                      className={`${isActive ? 'bg-blue-50/60' : 'hover:bg-gray-50 cursor-pointer'}`}
                      onClick={() => {
                        setCreating(false);
                        setSelectedOrgId(o.id);
                        setMessage(null);
                      }}
                    >
                      <td className="px-4 py-2 text-sm text-gray-900">{o.name || '—'}</td>
                      <td className="px-4 py-2 text-sm text-gray-700">{o.website ?? o.gov_domain ?? '—'}</td>
                      <td className="px-4 py-2 text-sm text-gray-700">{o.city ?? '—'}</td>
                      <td className="px-4 py-2 text-sm text-gray-700">{o.state ?? '—'}</td>
                    </tr>
                  );
                })}
                {filteredRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-sm text-gray-500">
                      No organizations found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {!isGlobalAdmin && (
            <p className="mt-3 text-xs text-gray-500">
              You don’t have global admin permissions. Only your own organization is visible.
            </p>
          )}
        </section>

        {/* RIGHT: Details (when a row is selected) or Create form */}
        <section className="lg:col-span-7 space-y-6">
          {/* Empty State when nothing selected and not creating */}
          {!creating && !selectedOrgId && (
            <div className="rounded-2xl border bg-white p-10 text-center text-sm text-gray-500">
              Select an organization from the table to view details
              {isGlobalAdmin && (
                <>
                  {' '}
                  or{' '}
                  <button
                    className="text-blue-600 hover:underline"
                    onClick={() => {
                      setCreating(true);
                      setSelectedOrgId(null);
                    }}
                  >
                    create a new one
                  </button>
                  .
                </>
              )}
            </div>
          )}

          {/* CREATE */}
          {creating && (
            <section className="rounded-2xl border bg-white p-6 shadow-sm">
              <div className="text-lg font-semibold mb-4">Create Organization</div>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Name *" value={newOrg.name} onChange={(v) => setNewOrg((p) => ({ ...p, name: v }))} />
                <Field label="Legal Name" value={newOrg.legal_name} onChange={(v) => setNewOrg((p) => ({ ...p, legal_name: v }))} />
                <Field label="Email" value={newOrg.email} onChange={(v) => setNewOrg((p) => ({ ...p, email: v }))} />
                <Field label="Phone" value={newOrg.phone} onChange={(v) => setNewOrg((p) => ({ ...p, phone: v }))} />
                <Field label="Website" value={newOrg.website} onChange={(v) => setNewOrg((p) => ({ ...p, website: v }))} placeholder="https://..." />
                <Field label="Agency Type" value={newOrg.agency_type} onChange={(v) => setNewOrg((p) => ({ ...p, agency_type: v }))} />
                <Field label="Gov Domain" value={newOrg.gov_domain} onChange={(v) => setNewOrg((p) => ({ ...p, gov_domain: v }))} placeholder="e.g., agency.gov" />

                {/* Address line 1 (CREATE) — Places ref */}
                <Field
                  label="Address line 1"
                  value={newOrg.address_line1}
                  onChange={(v) => setNewOrg((p) => ({ ...p, address_line1: v }))}
                  inputRef={createAddressRef}
                  placeholder="Start typing to search…"
                />
                <Field label="Address line 2" value={newOrg.address_line2} onChange={(v) => setNewOrg((p) => ({ ...p, address_line2: v }))} />
                <Field label="City" value={newOrg.city} onChange={(v) => setNewOrg((p) => ({ ...p, city: v }))} />
                <Field label="State / Province" value={newOrg.state} onChange={(v) => setNewOrg((p) => ({ ...p, state: v }))} />
                <Field label="Postal Code" value={newOrg.postal_code} onChange={(v) => setNewOrg((p) => ({ ...p, postal_code: v }))} />
                <Field label="Country" value={newOrg.country} onChange={(v) => setNewOrg((p) => ({ ...p, country: v }))} />
              </div>

              <div className="mt-4 flex items-center gap-2">
                <button
                  onClick={createOrganization}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-white shadow hover:bg-blue-700"
                >
                  Create
                </button>
                <button
                  onClick={() => setCreating(false)}
                  className="rounded-lg border border-gray-500 px-4 py-2 shadow-sm hover:bg-gray-50"
                >
                  Cancel
                </button>
              </div>
            </section>
          )}

          {/* DETAILS */}
          {!creating && !!selectedOrgId && organization && draft && (
            <>
              {/* Identity & logo */}
              <section className="rounded-2xl border bg-white p-6 shadow-sm">
                <div className="grid gap-6 md:grid-cols-[auto,1fr] md:items-start">
                  <div className="flex flex-col items-center gap-3">
                    <div className="relative h-24 w-24 overflow-hidden rounded-xl ring-1 ring-black/5 bg-gray-100">
                      {logoPreview || draft.logo_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={logoPreview ?? draft.logo_url ?? ''}
                          alt={
                            logoPreview
                              ? `Preview of new logo for ${draft.name ?? 'organization'}`
                              : `Logo of ${draft.name ?? 'organization'}`
                          }
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-gray-500">
                          <ImageIcon className="h-8 w-8" aria-hidden="true" />
                          <span className="sr-only">No logo</span>
                        </div>
                      )}
                    </div>
                    {canEdit && (
                      <>
                        <div className="flex flex-wrap justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="min-h-11 rounded-lg border border-gray-500 px-3 py-1.5 text-sm shadow-sm hover:bg-gray-50"
                            aria-describedby="org-logo-hint"
                          >
                            <Upload className="mr-2 inline h-4 w-4" aria-hidden="true" />
                            {logoPreview || draft.logo_url ? 'Change Logo' : 'Upload Logo'}
                          </button>
                          {(logoPreview || draft.logo_url) && (
                            <button
                              type="button"
                              onClick={onRemoveLogo}
                              className="min-h-11 rounded-lg border border-gray-500 px-3 py-1.5 text-sm shadow-sm hover:bg-gray-50"
                              aria-label={`Remove logo for ${draft.name ?? 'organization'}`}
                            >
                              Remove
                            </button>
                          )}
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept={LOGO_ACCEPT}
                            aria-label="Organization logo file"
                            className="hidden"
                            onChange={(e) => onLogoSelected(e.target.files?.[0])}
                          />
                        </div>
                        <p id="org-logo-hint" className="max-w-44 text-center text-xs text-gray-500">
                          PNG, JPG, WebP or SVG, up to 2 MB. Preview shows
                          before you save; uploads on Save changes.
                        </p>
                      </>
                    )}
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <Field
                      label="Organization Name"
                      value={draft.name ?? ''}
                      readOnly={!canEdit}
                      onChange={(v) => setDraft((prev) => (prev ? { ...prev, name: v } : prev))}
                    />
                    <Field
                      label="Legal Name"
                      value={draft.legal_name ?? ''}
                      readOnly={!canEdit}
                      onChange={(v) => setDraft((prev) => (prev ? { ...prev, legal_name: v } : prev))}
                    />
                    <Field
                      label="Agency Type"
                      value={draft.agency_type ?? ''}
                      readOnly={!canEdit}
                      onChange={(v) => setDraft((prev) => (prev ? { ...prev, agency_type: v } : prev))}
                    />
                    <Field
                      label="Gov Domain"
                      value={draft.gov_domain ?? ''}
                      readOnly={!canEdit}
                      onChange={(v) => setDraft((prev) => (prev ? { ...prev, gov_domain: v } : prev))}
                      placeholder="e.g., agency.gov"
                    />
                    <Field
                      label="Website"
                      value={draft.website ?? ''}
                      readOnly={!canEdit}
                      onChange={(v) => setDraft((prev) => (prev ? { ...prev, website: v } : prev))}
                      placeholder="https://..."
                    />
                  </div>
                </div>

                <div className="mt-6 grid gap-4 md:grid-cols-2">
                  <Field
                    label="Email"
                    value={draft.email ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, email: v } : prev))}
                  />
                  <Field
                    label="Phone"
                    value={draft.phone ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, phone: v } : prev))}
                  />
                </div>
              </section>

              {/* ADDRESS */}
              <SectionCard icon={<Globe2 className="h-5 w-5" />} title="Address" description="Organization mailing address.">
                <div className="grid gap-4 md:grid-cols-2">
                  {/* Address line 1 (EDIT) — Places ref */}
                  <Field
                    label="Address line 1"
                    value={draft.address_line1 ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, address_line1: v } : prev))}
                    inputRef={editAddressRef}
                    placeholder="Start typing to search…"
                  />
                  <Field
                    label="Address line 2"
                    value={draft.address_line2 ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, address_line2: v } : prev))}
                  />
                  <Field
                    label="City"
                    value={draft.city ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, city: v } : prev))}
                  />
                  <Field
                    label="State / Province"
                    value={draft.state ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, state: v } : prev))}
                  />
                  <Field
                    label="Postal Code"
                    value={draft.postal_code ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, postal_code: v } : prev))}
                  />
                  <Field
                    label="Country"
                    value={draft.country ?? ''}
                    readOnly={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, country: v } : prev))}
                  />
                </div>
              </SectionCard>

              {/* ACCESS CONTROLS */}
              <SectionCard title="Access & Registration" description="Control how users can join and access this org.">
                <div className="grid gap-4 md:grid-cols-2">
                  <Toggle
                    label="Allow self registration"
                    checked={!!draft.allow_self_registration}
                    disabled={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, allow_self_registration: v } : prev))}
                    help="If enabled, users can sign up and request to join this organization."
                  />
                  <Toggle
                    label="Require admin approval"
                    checked={draft.require_admin_approval ?? true}
                    disabled={!canEdit}
                    onChange={(v) => setDraft((prev) => (prev ? { ...prev, require_admin_approval: v } : prev))}
                    help="If enabled, an admin must approve new member requests."
                  />
                </div>
              </SectionCard>

              {/* INVITE CLIENTS */}
              <SectionCard title="Invite Clients" description="Share a signup link to let clients join this organization.">
                <div className="grid gap-3 md:grid-cols-[1fr,auto,auto] items-center">
                  <input aria-label="Client email (optional)"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="client@example.com (optional)"
                    className="w-full rounded-lg border border-gray-500 px-3 py-2 shadow-sm focus:focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    onClick={copyInviteLink}
                    className="inline-flex items-center gap-2 rounded-lg border border-gray-500 px-3 py-2 text-sm shadow-sm hover:bg-gray-50"
                  >
                    <Copy className="h-4 w-4" /> Copy Invite Link
                  </button>
                  <a
                    href={`mailto:${encodeURIComponent(inviteEmail)}?subject=${encodeURIComponent(
                      'Invitation to join organization'
                    )}&body=${encodeURIComponent(
                      `You have been invited to join ${draft?.name ?? 'our organization'}.\n\nUse this link to sign up:\n${buildInviteUrl(
                        organization.id
                      )}\n`
                    )}`}
                    className="inline-flex items-center gap-2 rounded-lg border border-gray-500 px-3 py-2 text-sm shadow-sm hover:bg-gray-50"
                  >
                    <Send className="h-4 w-4" /> Email Link
                  </a>
                </div>
                <div className="mt-2 text-xs text-gray-500">
                  Tip: The link encodes <code>org_id</code>. Your signup screen should attach new accounts to that org after verification.
                </div>
              </SectionCard>

              {/* SAVE BAR */}
              <div className="sticky bottom-4 z-10 flex justify-end">
                <div className="rounded-xl border bg-white/90 px-4 py-3 shadow backdrop-blur supports-[backdrop-filter]:bg-white/70">
                  <button
                    onClick={saveOrganization}
                    disabled={!canEdit || saving}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-white shadow hover:bg-blue-700 disabled:opacity-60"
                  >
                    {saving ? 'Saving…' : 'Save changes'}
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

/* =========================================================
   Reusable UI
   ========================================================= */

function SectionCard({
  icon,
  title,
  description,
  children,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border bg-white p-6 shadow-sm">
      <div className="flex items-center gap-2">
        {icon && <div className="text-gray-600">{icon}</div>}
        <h2 className="text-lg font-semibold">{title}</h2>
      </div>
      {description && <p className="mt-1 text-sm text-gray-500">{description}</p>}
      <div className="mt-6 space-y-4">{children}</div>
    </section>
  );
}

type InputRef =
  | React.RefObject<HTMLInputElement | null>
  | React.MutableRefObject<HTMLInputElement | null>;

function Field({
  label,
  value,
  onChange,
  placeholder,
  readOnly,
  inputRef,
}: {
  label: string;
  value: string;
  onChange?: (v: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  /** Optional ref to wire Google Places Autocomplete (for Address line 1 inputs) */
  inputRef?: InputRef;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-gray-700">{label}</span>
      <input
        ref={(el) => {
          if (inputRef && 'current' in inputRef) inputRef.current = el;
        }}
        type="text"
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        placeholder={placeholder}
        readOnly={readOnly}
        autoComplete="off"
        className={`w-full rounded-lg border border-gray-500 px-3 py-2 shadow-sm focus:focus:ring-2 focus:ring-blue-600 ${
          readOnly ? 'bg-gray-50 text-gray-500' : ''
        }`}
      />
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
  help,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  help?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between rounded-xl border p-4">
      <div>
        <div className="text-sm font-medium text-gray-800">{label}</div>
        {help && <div className="text-xs text-gray-500">{help}</div>}
      </div>
      <label className={`relative inline-flex cursor-pointer items-center ${disabled ? 'opacity-60' : ''}`}>
        <input
          type="checkbox"
          className="peer sr-only"
          checked={checked}
          onChange={(e) => !disabled && onChange(e.target.checked)}
          disabled={disabled}
        />
        <div className="peer h-6 w-11 rounded-full bg-gray-200 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-blue-600 peer-checked:after:translate-x-5" />
      </label>
    </div>
  );
}
``
