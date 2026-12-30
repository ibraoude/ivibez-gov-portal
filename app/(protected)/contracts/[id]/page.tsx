"use client";

// Edit Contract — same form as Create New Contract (0024), auto-populated
// from contracts_visible, plus the retained lifecycle / deliverables /
// vendor submissions / activity sections and Status.
//
// Visibility (0016): admin edits any org contract; manager/member only
// contracts assigned to them (owner_id). Financial fields render only
// for owner/admin/manager; client + assigned-manager pickers are
// admin-only; contractor picker is admin/manager. Masked/admin-only
// keys are omitted from the save payload for non-admins so stored
// values are never blanked. Contract number is locked and never sent.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  CalendarRange, DollarSign, FileSignature, Link2, Lock, Upload, Users,
} from "lucide-react";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";
import { displayName } from "@/lib/display-name";
import {
  supabase, useProfile, input, label, btnPrimary, btnGhost, card,
  PageHeader, ErrorNote,
} from "@/app/components/backoffice/shared";
import {
  SOURCE_OPTIONS, ENTITY_OPTIONS, ENTITY_FROM_REQUEST, PAYMENT_TERMS,
  normalizeEntityType, normalizeSourceType, sourceOptionLabel, sourceNoun,
  type ContractSourceType as SourceType,
  type ServiceRequestRow, type CrmRow, type ProposalRow, type SourceRow,
} from "@/lib/contracts/contract-form";
import ContractTimeline from "@/components/contracts/ContractTimeline";
import DeliverablesSection from "@/components/contracts/DeliverablesSection";
import ContractProgress from "@/app/components/contracts/ContractProgress";
import AwardKickoffPanel from "@/app/components/contracts/AwardKickoffPanel";
import QuoteProfitPanel from "@/app/components/quotes/QuoteProfitPanel";
import VendorSubmissions from "@/components/contracts/VendorSubmissions";
import ContractActivityTimeline from "@/components/contracts/ContractActivityTimeline";
import { logContractActivity } from "@/lib/contracts/log-contract-activity";
import { CONTRACT_ACTIVITY_TYPES } from "@/lib/contracts/activity-types";

const control = `${input} min-h-11`;

type DirectoryPerson = {
  id: string; full_name: string | null; first_name: string | null;
  last_name: string | null; role: string | null;
};
type ContractorRow = {
  id: string; company_name: string | null; contact_name: string | null;
  status: string | null;
};
type PickerState<T> = { rows: T[]; loading: boolean; error: string; loaded: boolean };
const emptyPicker = <T,>(): PickerState<T> => ({ rows: [], loading: false, error: "", loaded: false });

type Attachment = {
  name: string; path: string; size: number | null; updatedAt: string | null;
  // client_documents row for this file (0031); null until registered
  // (pre-migration) — visibility then cannot be toggled yet.
  docId: string | null; clientVisible: boolean | null;
};

type FormState = {
  source_type: SourceType;
  source_id: string;
  entity_type: string;
  entity_name: string;
  title: string;
  description: string;
  location: string;
  final_amount: string;
  payment_terms: string;
  period_start: string;
  period_end: string;
  client_id: string;
  contractor_id: string;
  owner_id: string;
  status: string;
  admin_status: string;
};

const emptyForm: FormState = {
  source_type: "manual", source_id: "", entity_type: "", entity_name: "",
  title: "", description: "", location: "", final_amount: "",
  payment_terms: "", period_start: "", period_end: "", client_id: "",
  contractor_id: "", owner_id: "", status: "", admin_status: "",
};

export default function EditContractPage() {
  const params = useParams() as { id: string };
  const id = params.id;
  const router = useRouter();
  const { profile, loading: profileLoading } = useProfile();
  const isAdmin = Boolean(profile?.isAdmin) && !profile?.employeeView; // admin controls hidden in employee view
  const canSeeValues = Boolean(profile?.canSeeValues); // owner/admin/manager, masked in employee view
  const canAssignContractor = canSeeValues;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const errorRef = useRef<HTMLDivElement | null>(null);

  const [form, setForm] = useState<FormState>(emptyForm);
  const [contractNumber, setContractNumber] = useState("");
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [vendorName, setVendorName] = useState<string | null>(null);
  const [ownerName, setOwnerName] = useState<string | null>(null);
  const [submissionStatus, setSubmissionStatus] = useState<string | null>(null);
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [originalStatus, setOriginalStatus] = useState<string | null>(null);
  const [prefillNote, setPrefillNote] = useState("");
  const [sourceSearch, setSourceSearch] = useState("");

  const [files, setFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentsError, setAttachmentsError] = useState("");
  const [attachmentBusy, setAttachmentBusy] = useState<string | null>(null);
  const [attachmentsClientVisible, setAttachmentsClientVisible] = useState(false);
  const [shareDoc, setShareDoc] = useState({ title: "", fileUrl: "", email: "" });
  const [shareBusy, setShareBusy] = useState(false);
  const [shareNotice, setShareNotice] = useState("");

  const [sourceRows, setSourceRows] = useState<Partial<Record<Exclude<SourceType, "manual">, PickerState<SourceRow>>>>({});
  const sourceRequested = useRef<Set<string>>(new Set());
  const [clients, setClients] = useState<PickerState<DirectoryPerson>>(emptyPicker());
  const [managers, setManagers] = useState<PickerState<DirectoryPerson>>(emptyPicker());
  const [contractors, setContractors] = useState<PickerState<ContractorRow>>(emptyPicker());

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => set({ [e.target.name]: e.target.value } as Partial<FormState>);

  const draftKey = `ivibez-contract-edit-draft-${id}`;

  // ---- Load + auto-populate -------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const { data, error: loadErr } = await supabase
          .from("contracts_visible")
          .select(
            "id,org_id,tracking_id,contract_number,source_type,source_request_id," +
            "service_request_id,source_crm_contact_id,source_proposal_id,contractor_id," +
            "entity_type,entity_name,gov_type,title,description,location,final_amount," +
            "payment_terms,period_start,period_end,client_id,owner_id,vendor_id," +
            "status,admin_status"
          )
          .eq("id", id)
          .maybeSingle();
        if (loadErr) throw new Error(loadErr.message);
        if (!data) throw new Error("Contract not found, or it is not assigned to you.");
        const c = data as Record<string, any>;

        const { data: submission } = await supabase
          .from("contract_completion_submissions")
          .select("id,completion_status")
          .eq("contract_id", id)
          .maybeSingle();

        const nameIds = [c.owner_id, c.vendor_id].filter(Boolean) as string[];
        const names: Record<string, string> = {};
        if (nameIds.length) {
          const { data: people } = await supabase
            .from("profiles_directory")
            .select("id,full_name,first_name,last_name")
            .in("id", nameIds);
          (people ?? []).forEach((p: any) => {
            names[p.id] = displayName(p, "Team member");
          });
        }
        if (cancelled) return;

        const sourceType = normalizeSourceType(c.source_type);
        const sourceId =
          sourceType === "service_request"
            ? (c.source_request_id ?? c.service_request_id ?? "")
            : sourceType === "crm"
              ? (c.source_crm_contact_id ?? "")
              : sourceType === "proposal"
                ? (c.source_proposal_id ?? "")
                : "";

        let loaded: FormState = {
          source_type: sourceType,
          source_id: sourceId ?? "",
          entity_type: normalizeEntityType(c.entity_type, c.gov_type),
          entity_name: c.entity_name ?? "",
          title: c.title ?? "",
          description: c.description ?? "",
          location: c.location ?? "",
          final_amount: c.final_amount != null ? String(c.final_amount) : "",
          payment_terms: c.payment_terms ?? "",
          period_start: c.period_start ? String(c.period_start).slice(0, 10) : "",
          period_end: c.period_end ? String(c.period_end).slice(0, 10) : "",
          client_id: c.client_id ?? "",
          contractor_id: c.contractor_id ?? "",
          owner_id: c.owner_id ?? "",
          status: c.status ?? "",
          admin_status: c.admin_status ?? "",
        };

        // Unsaved draft from a session-expired save wins over stored data.
        try {
          const raw = window.sessionStorage.getItem(draftKey);
          if (raw) {
            loaded = { ...loaded, ...JSON.parse(raw) };
            setPrefillNote("Restored your unsaved entries from before sign-in — review, then Save Changes.");
          }
        } catch {}

        setForm(loaded);
        setContractNumber(c.contract_number ?? "");
        setTrackingId(c.tracking_id ?? null);
        setOrgId(c.org_id ?? null);
        setOriginalStatus(c.status ?? null);
        setSubmissionStatus(submission?.completion_status ?? null);
        setSubmissionId(submission?.id ?? null);
        setOwnerName(c.owner_id ? names[c.owner_id] ?? "Team member" : null);
        setVendorName(c.vendor_id ? names[c.vendor_id] ?? "Assigned vendor" : null);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || "Failed to load contract");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // ---- Existing attachments (contracts bucket: <org>/<contract>/…) ---------
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    (async () => {
      const prefix = `${orgId}/${id}`;
      const { data, error: listErr } = await supabase.storage
        .from("contracts")
        .list(prefix, { limit: 100, sortBy: { column: "created_at", order: "desc" } });
      if (cancelled) return;
      if (listErr) {
        setAttachmentsError(`Could not list existing attachments: ${listErr.message}`);
        return;
      }
      const listed = (data ?? [])
        .filter((f) => f.name && f.id) // folders have no id
        .map((f) => ({
          name: f.name.replace(/^\d+_/, ""),
          path: `${prefix}/${f.name}`,
          size: (f.metadata as any)?.size ?? null,
          updatedAt: f.updated_at ?? f.created_at ?? null,
          docId: null as string | null,
          clientVisible: null as boolean | null,
        }));
      setAttachments(listed);
      // Merge client_documents rows (0031): this also registers any
      // attachment still missing a row, hidden from the client.
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`/api/client-documents?contractId=${id}`, {
          headers: session?.access_token
            ? { Authorization: `Bearer ${session.access_token}` }
            : {},
        });
        const json = await res.json().catch(() => ({}));
        if (!cancelled && res.ok && Array.isArray(json.documents)) {
          type DocRow = { id: string; storage_path: string | null; client_visible?: boolean | null };
          const byPath = new Map<string, DocRow>(
            (json.documents as DocRow[])
              .filter((d) => d.storage_path)
              .map((d) => [d.storage_path as string, d])
          );
          setAttachments((prev) =>
            prev.map((att) => {
              const doc = byPath.get(att.path);
              return doc
                ? { ...att, docId: doc.id, clientVisible: doc.client_visible === true }
                : att;
            })
          );
        }
      } catch { /* visibility unknown until next load; files still listed */ }
    })();
    return () => { cancelled = true; };
  }, [orgId, id, savedNote]);

  async function openAttachment(att: Attachment) {
    setAttachmentBusy(att.path);
    try {
      const { data, error: signErr } = await supabase.storage
        .from("contracts")
        .createSignedUrl(att.path, 300);
      if (signErr || !data?.signedUrl) throw new Error(signErr?.message || "No link returned");
      window.open(data.signedUrl, "_blank", "noopener");
    } catch (err: any) {
      showError(`Could not open ${att.name}: ${err?.message || "unknown error"}`);
    } finally {
      setAttachmentBusy(null);
    }
  }

  async function removeAttachment(att: Attachment) {
    if (!window.confirm(`Remove attachment “${att.name}”? This cannot be undone.`)) return;
    setAttachmentBusy(att.path);
    try {
      // Drop the client_documents row first so the client loses
      // access immediately, even if the storage delete then fails.
      if (att.docId) {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`/api/client-documents/${att.docId}`, {
          method: "DELETE",
          headers: session?.access_token
            ? { Authorization: `Bearer ${session.access_token}` }
            : {},
        });
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          throw new Error(json.error || "Could not remove the document record");
        }
      }
      const { error: rmErr } = await supabase.storage.from("contracts").remove([att.path]);
      if (rmErr) throw new Error(rmErr.message);
      setAttachments((prev) => prev.filter((a) => a.path !== att.path));
    } catch (err: any) {
      showError(`Could not remove ${att.name}: ${err?.message || "unknown error"}`);
    } finally {
      setAttachmentBusy(null);
    }
  }

  // Admin-only: show/hide an attachment to the contract's client
  // (portal + signed links + download all follow this flag, 0031).
  async function toggleAttachmentVisibility(att: Attachment) {
    if (!att.docId || att.clientVisible === null) return;
    const next = !att.clientVisible;
    setAttachmentBusy(att.path);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/client-documents/${att.docId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token
            ? { Authorization: `Bearer ${session.access_token}` }
            : {}),
        },
        body: JSON.stringify({ clientVisible: next }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not update visibility");
      setAttachments((prev) =>
        prev.map((a) =>
          a.path === att.path ? { ...a, clientVisible: json.clientVisible === true } : a
        )
      );
    } catch (err: any) {
      showError(`Could not update visibility for ${att.name}: ${err?.message || "unknown error"}`);
    } finally {
      setAttachmentBusy(null);
    }
  }

  // ---- Pickers (same sources as the New Contract form) ----------------------
  useEffect(() => {
    if (!profile || loading) return;
    let cancelled = false;
    const directory = () => {
      let q = supabase.from("profiles_directory")
        .select("id,full_name,first_name,last_name,role");
      if (orgId) q = q.eq("org_id", orgId);
      return q.order("full_name");
    };
    if (canAssignContractor) {
      (async () => {
        setContractors((s) => ({ ...s, loading: true }));
        const { data, error: err } = await supabase.from("contractors")
          .select("id,company_name,contact_name,status")
          .in("status", ["active", "onboarding", "inactive"])
          .order("company_name");
        if (cancelled) return;
        setContractors({
          rows: (data ?? []) as ContractorRow[], loading: false,
          error: err?.message ?? "", loaded: true,
        });
      })();
    }
    if (isAdmin) {
      (async () => {
        setClients((s) => ({ ...s, loading: true }));
        setManagers((s) => ({ ...s, loading: true }));
        const [{ data: clientRows, error: cErr }, { data: managerRows, error: mErr }] =
          await Promise.all([
            directory().eq("role", "client"),
            directory().in("role", ["owner", "admin", "manager"]),
          ]);
        if (cancelled) return;
        setClients({
          rows: (clientRows ?? []) as DirectoryPerson[], loading: false,
          error: cErr?.message ?? "", loaded: true,
        });
        setManagers({
          rows: (managerRows ?? []) as DirectoryPerson[], loading: false,
          error: mErr?.message ?? "", loaded: true,
        });
      })();
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, loading, isAdmin, canAssignContractor, orgId]);

  useEffect(() => {
    const source = form.source_type;
    if (source === "manual" || !canSeeValues) return;
    // Ref guard, NOT sourceRows state: depending on sourceRows made the
    // loading setState re-run this effect, whose cleanup cancelled the
    // in-flight fetch -- picker stuck on "Loading…" forever, so a service
    // request could never be selected/linked in Edit Contract.
    if (sourceRequested.current.has(source)) return;
    sourceRequested.current.add(source);
    // No cancellation: result only fills the per-source cache, so a
    // source switch mid-fetch must not strand that picker on loading.
    setSourceRows((s) => ({ ...s, [source]: { ...emptyPicker<SourceRow>(), loading: true } }));
    (async () => {
      const query =
        source === "service_request"
          ? supabase.from("service_requests_visible")
              .select("id,title,tracking_id,requester_email,gov_entity_type,gov_entity_name,description,client_id,budget_amount,form_data")
              .order("created_at", { ascending: false })
          : source === "crm"
            ? supabase.from("crm_contacts_visible")
                .select("id,name,company,email,service_interest,estimated_value")
                .order("created_at", { ascending: false })
            : supabase.from("proposals_visible")
                .select("id,title,agency,estimated_value,awarded_value,solicitation_number")
                .order("created_at", { ascending: false });
      const { data, error: err } = await query;
      if (err) sourceRequested.current.delete(source); // allow retry
      setSourceRows((s) => ({
        ...s,
        [source]: {
          rows: (data ?? []) as SourceRow[], loading: false,
          error: err?.message ?? "", loaded: true,
        },
      }));
    })();
  }, [form.source_type, canSeeValues]);

  const activeSource = form.source_type === "manual" ? null : sourceRows[form.source_type];
  const filteredSourceRows = useMemo(() => {
    if (!activeSource || form.source_type === "manual") return [];
    const q = sourceSearch.trim().toLowerCase();
    const rows = q
      ? activeSource.rows.filter((r) =>
          sourceOptionLabel(form.source_type, r).toLowerCase().includes(q))
      : activeSource.rows;
    // Always keep the currently linked record selectable.
    if (form.source_id && !rows.some((r) => r.id === form.source_id)) {
      const linked = activeSource.rows.find((r) => r.id === form.source_id);
      if (linked) return [linked, ...rows];
    }
    return rows;
  }, [activeSource, form.source_type, form.source_id, sourceSearch]);

  function changeSource(source_type: SourceType) {
    set({ source_type, source_id: "" });
    setSourceSearch("");
    setPrefillNote("");
  }

  function selectSourceRecord(sourceId: string) {
    set({ source_id: sourceId });
    if (!sourceId || form.source_type === "manual") { setPrefillNote(""); return; }
    const row = activeSource?.rows.find((r) => r.id === sourceId);
    if (!row) return;
    const patch: Partial<FormState> = {};
    if (form.source_type === "service_request") {
      const r = row as ServiceRequestRow;
      if (r.title) patch.title = r.title;
      if (r.description) patch.description = r.description;
      const entity = ENTITY_FROM_REQUEST[(r.gov_entity_type ?? "").trim().toLowerCase()];
      if (entity) patch.entity_type = entity;
      if (r.gov_entity_name) patch.entity_name = r.gov_entity_name;
      if (isAdmin && r.client_id) patch.client_id = r.client_id;
    } else if (form.source_type === "crm") {
      const r = row as CrmRow;
      const who = r.company || r.name || "";
      patch.title = r.service_interest
        ? (who ? `${r.service_interest} — ${who}` : r.service_interest)
        : (who ? `Contract — ${who}` : "");
      if (r.service_interest) patch.description = `Service interest: ${r.service_interest}`;
      if (who) patch.entity_name = who;
      if (r.estimated_value != null) patch.final_amount = String(r.estimated_value);
    } else {
      const r = row as ProposalRow;
      if (r.title) patch.title = r.title;
      if (r.solicitation_number) patch.description = `Solicitation: ${r.solicitation_number}`;
      if (r.agency) patch.entity_name = r.agency;
      const amount = r.awarded_value ?? r.estimated_value;
      if (amount != null) patch.final_amount = String(amount);
    }
    set(patch);
    const budgetNote = form.source_type === "service_request"
      ? (() => { const r = row as ServiceRequestRow;
          return r.budget_amount != null
            ? ` Client budget $${Number(r.budget_amount).toLocaleString()} (contract amount left unchanged).`
            : r.form_data?.budget ? ` Client budget range: ${r.form_data.budget}.` : ""; })()
      : "";
    setPrefillNote("Prefilled from the linked record — review and edit anything before saving." + budgetNote);
  }

  function showError(message: string) {
    setError(message);
    requestAnimationFrame(() => errorRef.current?.focus());
  }

  // ---- Save (session-refresh + one 401 retry, like Create) ------------------
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError("");
    setSavedNote("");
    if (!form.title.trim()) { showError("Contract title is required."); return; }
    if (canSeeValues && form.source_type !== "manual" && !form.source_id) {
      showError("Select the linked record for this source, or switch the source to Manual.");
      return;
    }
    if (form.period_start && form.period_end && form.period_end < form.period_start) {
      showError("End date must be on or after the start date.");
      return;
    }
    if (form.final_amount && Number(form.final_amount) < 0) {
      showError("Contract amount cannot be negative.");
      return;
    }
    try {
      setSaving(true);
      setSessionExpired(false);
      const submitOnce = async () => {
        let { data: sessionData } = await supabase.auth.getSession();
        const expiresAt = sessionData.session?.expires_at ?? 0;
        if (!sessionData.session || expiresAt * 1000 < Date.now() + 60_000) {
          const refreshed = await supabase.auth.refreshSession();
          if (refreshed.data.session) sessionData = { session: refreshed.data.session };
        }
        const accessToken = sessionData.session?.access_token;
        const captchaToken = await getRecaptchaToken("contract_update");
        const body = new FormData();
        body.set("captchaToken", captchaToken);
        // contract_number is locked — never sent.
        body.set("source_type", form.source_type);
        if (canSeeValues) body.set("source_id", form.source_type === "manual" ? "" : form.source_id);
        body.set("entity_type", form.entity_type);
        body.set("entity_name", form.entity_name.trim());
        body.set("title", form.title.trim());
        body.set("description", form.description.trim());
        body.set("location", form.location.trim());
        if (canSeeValues) {
          body.set("final_amount", form.final_amount);
          body.set("payment_terms", form.payment_terms);
          body.set("contractor_id", form.contractor_id);
        }
        body.set("period_start", form.period_start);
        body.set("period_end", form.period_end);
        body.set("status", form.status);
        if (isAdmin) {
          body.set("client_id", form.client_id);
          body.set("owner_id", form.owner_id);
          body.set("admin_status", form.admin_status);
        }
        files.forEach((f) => body.append("files", f));
        if (isAdmin && attachmentsClientVisible) {
          body.set("attachments_client_visible", "true");
        }
        const res = await fetch(`/api/contracts/${id}`, {
          method: "PUT",
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
          body,
        });
        const json = await res.json().catch(() => ({}));
        return { res, json };
      };
      let { res, json } = await submitOnce();
      if (res.status === 401) {
        await supabase.auth.refreshSession().catch(() => null);
        ({ res, json } = await submitOnce());
      }
      if (!res.ok) {
        if (res.status === 401) {
          try { window.sessionStorage.setItem(draftKey, JSON.stringify(form)); } catch {}
          setSessionExpired(true);
        }
        showError(json.error || "Update failed — nothing was saved.");
        return;
      }
      try { window.sessionStorage.removeItem(draftKey); } catch {}
      setFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (originalStatus && originalStatus !== form.status) {
        await logContractActivity({
          supabase,
          contractId: id,
          activityType: CONTRACT_ACTIVITY_TYPES.STATUS_CHANGED,
          note: `Status changed from ${originalStatus} to ${form.status}`,
          metadata: { previous_status: originalStatus, new_status: form.status },
        }).catch(() => null);
        setOriginalStatus(form.status);
      }
      setSavedNote(
        `Saved${json.uploaded ? ` — ${json.uploaded} attachment(s) uploaded` : ""}.`
      );
    } catch (err) {
      console.error(err);
      showError("Unexpected error — nothing was saved. Please try again.");
    } finally {
      setSaving(false);
    }
  }


  async function handleDeleteContract() {
    if (!window.confirm("Delete this contract? This cannot be undone.")) return;
    setDeleting(true);
    // Base table; admin-only here and in RLS (0016).
    const { error: delErr } = await supabase.from("contracts").delete().eq("id", id);
    if (delErr) {
      setDeleting(false);
      setError(delErr.message);
      return;
    }
    router.push("/contracts");
  }

  async function shareDocumentWithClient() {
    if (shareBusy) return;
    setShareBusy(true); setShareNotice("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/client-documents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          contractId: id, title: shareDoc.title.trim(),
          fileUrl: shareDoc.fileUrl.trim(), email: shareDoc.email.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not share document");
      setShareNotice(data.emailStatus === "sent"
        ? `Document shared — secure link emailed to ${shareDoc.email.trim()}.`
        : `Document saved; email status: ${data.emailStatus} (see Email Log).`);
      setShareDoc({ title: "", fileUrl: "", email: "" });
    } catch (e) {
      showError(e instanceof Error ? e.message : "Could not share document");
    } finally { setShareBusy(false); }
  }

  if (loading || profileLoading) {
    return (
      <div className="w-full min-w-0" aria-busy="true">
        <PageHeader title="Edit Contract" sub="Loading contract…" />
        <div className={`${card} space-y-3`}>
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-11 w-full animate-pulse rounded bg-slate-100" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !contractNumber && !form.title) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Edit Contract" />
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <ErrorNote error={error} />
        </div>
        <Link href="/contracts" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
          Back to contracts
        </Link>
      </div>
    );
  }

  const noun = sourceNoun(form.source_type);
  const linkedClientMissing = Boolean(
    form.client_id && clients.loaded && !clients.rows.some((c) => c.id === form.client_id)
  );
  const ownerMissing = Boolean(
    form.owner_id && managers.loaded && !managers.rows.some((m) => m.id === form.owner_id)
  );
  const contractorMissing = Boolean(
    form.contractor_id && contractors.loaded &&
    !contractors.rows.some((c) => c.id === form.contractor_id)
  );
  const linkedSourceMissing = Boolean(
    form.source_id && activeSource?.loaded &&
    !activeSource.rows.some((r) => r.id === form.source_id)
  );
  const paymentTermsCustom = Boolean(
    form.payment_terms && !PAYMENT_TERMS.includes(form.payment_terms)
  );

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Edit Contract"
        sub={trackingId ? `Tracking ID: ${trackingId}` : undefined}
      />

      {/* Actions moved here from the contracts list (rows are clickable). */}
      <nav aria-label="Contract actions" className="mb-4 flex flex-wrap gap-2">
        <Link href="/contracts" className={`${btnGhost} inline-flex min-h-11 items-center`}>
          ← All contracts
        </Link>
        <Link href="#award-kickoff" className={`${btnGhost} inline-flex min-h-11 items-center`}>
          Award &amp; Kickoff
        </Link>
        {canSeeValues && (submissionId ? (
          <Link href={`/contracts/completion-review/${submissionId}`} className={`${btnGhost} inline-flex min-h-11 items-center`}>
            Reviews
          </Link>
        ) : (
          <span className={`${btnGhost} inline-flex min-h-11 items-center cursor-not-allowed opacity-60`} aria-disabled="true" title="No completion submitted yet">
            Reviews
          </span>
        ))}
        {canSeeValues && (
          <Link href={`/contracts/payment-approval/${id}`} className={`${btnGhost} inline-flex min-h-11 items-center`}>
            Payment
          </Link>
        )}
        {canSeeValues && (
          <Link
            href={`/bid-opportunities/new?source_type=contract&source_id=${id}`}
            className={`${btnGhost} inline-flex min-h-11 items-center`}
          >
            Publish to contractors
          </Link>
        )}
        {isAdmin && (
          <button
            type="button"
            onClick={handleDeleteContract}
            disabled={deleting}
            className="inline-flex min-h-11 items-center rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
          >
            {deleting ? "Deleting…" : "Delete contract"}
          </button>
        )}
      </nav>

      <div ref={errorRef} tabIndex={-1} className="outline-none">
        <ErrorNote error={error} />
      </div>
      {savedNote && (
        <p role="status" className="mb-4 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {savedNote}
        </p>
      )}
      {sessionExpired && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Your entries are saved on this device.{" "}
          <Link href={`/login?returnTo=/contracts/${id}`} className="font-semibold underline">
            Sign in again
          </Link>{" "}
          and you will come back to this form filled in (re-select any new attachments).
        </p>
      )}

      {/* Lifecycle / deliverables / vendor submissions / activity (retained) */}
      <div className="mb-6 space-y-6">
        <section className={card} aria-label="Contract lifecycle">
          <h2 className="mb-2 border-b border-slate-200 pb-3 text-lg font-semibold text-[#0a1f44]">
            Contract Lifecycle
          </h2>
          <ContractTimeline
            status={form.status || "draft"}
            vendorAssigned={Boolean(vendorName || form.contractor_id)}
            submissionStatus={submissionStatus}
          />
          {(ownerName || vendorName) && (
            <p className="mt-3 text-sm text-slate-600">
              {ownerName && <>Contract owner: <span className="font-medium">{ownerName}</span></>}
              {ownerName && vendorName && " · "}
              {vendorName && <>Assigned vendor: <span className="font-medium">{vendorName}</span></>}
            </p>
          )}
        </section>
        {/* Post-win operations: award, delivery model + crew/contractor,
            labor, kickoff, invoice schedule, compliance, profit summary.
            Degrades gracefully before migration 0033. */}
        <AwardKickoffPanel
          contractId={id}
          orgId={orgId}
          proposalId={form.source_type === "proposal" ? form.source_id || null : null}
          contractorId={form.contractor_id || null}
          vendorName={vendorName}
          canSeeValues={canSeeValues}
          isAdmin={isAdmin}
        />
        <DeliverablesSection contractId={id} />
        <div id="contract-progress" className="scroll-mt-24">
          <ContractProgress contractId={id} mode={canSeeValues ? "admin" : "employee"} />
        </div>
        {canSeeValues && (
          <div id="contract-profit" className="scroll-mt-24">
            <QuoteProfitPanel
              mode="contract"
              contractId={id}
              requestId={form.source_type === "service_request" ? form.source_id || null : null}
              crmContactId={form.source_type === "crm" ? form.source_id || null : null}
              title={form.title}
              canManage={canSeeValues}
              isAdmin={isAdmin}
            />
          </div>
        )}
        <VendorSubmissions contractId={id} />
        <section className={card} aria-label="Contract activity">
          <h2 className="mb-2 border-b border-slate-200 pb-3 text-lg font-semibold text-[#0a1f44]">
            Contract Activity
          </h2>
          <ContractActivityTimeline contractId={id} />
        </section>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <Section title="Contract Information" icon={<FileSignature className="h-5 w-5" aria-hidden="true" />}>
          <div>
            <label htmlFor="contract-number" className={label}>Contract number</label>
            <div className="relative">
              <input
                id="contract-number" type="text" readOnly aria-readonly="true"
                value={contractNumber || "Auto-generated"}
                className={`${control} bg-slate-50 pr-11 text-slate-500`}
              />
              <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Locked — assigned by the system when the contract was created. It cannot be edited.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="source-type" className={label}>Source</label>
              <select
                id="source-type" name="source_type" className={control}
                value={form.source_type}
                disabled={!canSeeValues}
                onChange={(e) => changeSource(e.target.value as SourceType)}
              >
                {SOURCE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="entity-type" className={label}>Entity</label>
              <select
                id="entity-type" name="entity_type" className={control}
                value={form.entity_type} onChange={handleChange}
              >
                {ENTITY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
          </div>

          {form.source_type !== "manual" && canSeeValues && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0a1f44]">
                <Link2 className="h-4 w-4" aria-hidden="true" />
                Linked {noun}
              </div>
              <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="source-search" className={label}>Search</label>
                  <input
                    id="source-search" type="search" className={control}
                    placeholder={`Search ${noun}s…`}
                    value={sourceSearch}
                    onChange={(e) => setSourceSearch(e.target.value)}
                    disabled={activeSource?.loading}
                  />
                </div>
                <div>
                  <label htmlFor="source-id" className={label}>
                    {SOURCE_OPTIONS.find((o) => o.value === form.source_type)?.label} record *
                  </label>
                  <select
                    id="source-id" name="source_id" className={control}
                    value={form.source_id}
                    onChange={(e) => selectSourceRecord(e.target.value)}
                    disabled={activeSource?.loading}
                    required
                  >
                    <option value="">
                      {activeSource?.loading ? `Loading ${noun}s…` : `Select a ${noun}`}
                    </option>
                    {linkedSourceMissing && (
                      <option value={form.source_id}>Linked {noun} (current)</option>
                    )}
                    {filteredSourceRows.map((r) => (
                      <option key={r.id} value={r.id}>
                        {sourceOptionLabel(form.source_type, r)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {activeSource?.error && (
                <p role="alert" className="mt-2 text-sm text-red-700">
                  Could not load {noun}s: {activeSource.error}
                </p>
              )}
              {prefillNote && (
                <p role="status" className="mt-2 text-sm text-emerald-800">{prefillNote}</p>
              )}
            </div>
          )}
          {form.source_type !== "manual" && !canSeeValues && (
            <p className="text-sm text-slate-600">
              Source: {SOURCE_OPTIONS.find((o) => o.value === form.source_type)?.label}
              {form.source_id ? " (linked record on file)" : ""}
            </p>
          )}

          <div>
            <label htmlFor="entity-name" className={label}>Entity name</label>
            <input
              id="entity-name" name="entity_name" type="text" className={control}
              placeholder="e.g. Agency, county, company, or person name"
              autoComplete="organization"
              value={form.entity_name} onChange={handleChange}
            />
          </div>

          <div>
            <label htmlFor="contract-title" className={label}>
              Contract title <span aria-hidden="true">*</span>
              <span className="sr-only">(required)</span>
            </label>
            <input
              id="contract-title" name="title" type="text" required className={control}
              placeholder="Short project description"
              value={form.title} onChange={handleChange}
            />
          </div>

          <div>
            <label htmlFor="contract-description" className={label}>Scope of work</label>
            <textarea
              id="contract-description" name="description" rows={4}
              className={`${control} min-h-24`}
              placeholder="Detailed scope of work or notes"
              value={form.description} onChange={handleChange}
            />
          </div>

          <div>
            <label htmlFor="contract-location" className={label}>Location</label>
            <input
              id="contract-location" name="location" type="text" className={control}
              placeholder="City, State or site address"
              value={form.location} onChange={handleChange}
            />
          </div>
        </Section>

        {canSeeValues && (
          <Section title="Financial Details" icon={<DollarSign className="h-5 w-5" aria-hidden="true" />}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="final-amount" className={label}>Contract amount ($)</label>
                <input
                  id="final-amount" name="final_amount" type="number"
                  min="0" step="0.01" inputMode="decimal" className={control}
                  placeholder="e.g. 250000"
                  value={form.final_amount} onChange={handleChange}
                />
              </div>
              <div>
                <label htmlFor="payment-terms" className={label}>Payment terms</label>
                <select
                  id="payment-terms" name="payment_terms" className={control}
                  value={form.payment_terms} onChange={handleChange}
                >
                  <option value="">Select payment terms</option>
                  {paymentTermsCustom && (
                    <option value={form.payment_terms}>{form.payment_terms}</option>
                  )}
                  {PAYMENT_TERMS.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            </div>
          </Section>
        )}

        <Section title="Period of Performance" icon={<CalendarRange className="h-5 w-5" aria-hidden="true" />}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="period-start" className={label}>Start date</label>
              <input
                id="period-start" name="period_start" type="date" className={control}
                value={form.period_start} onChange={handleChange}
              />
            </div>
            <div>
              <label htmlFor="period-end" className={label}>End date</label>
              <input
                id="period-end" name="period_end" type="date" className={control}
                min={form.period_start || undefined}
                value={form.period_end} onChange={handleChange}
              />
            </div>
          </div>
        </Section>

        <Section title="Ownership & Assignment" icon={<Users className="h-5 w-5" aria-hidden="true" />}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {isAdmin ? (
              <div>
                <label htmlFor="owner-id" className={label}>Assigned manager</label>
                <select
                  id="owner-id" name="owner_id" className={control}
                  value={form.owner_id} onChange={handleChange}
                  disabled={managers.loading}
                >
                  <option value="">No manager assigned</option>
                  {ownerMissing && (
                    <option value={form.owner_id}>
                      {ownerName ? `${ownerName} (current)` : "Current assignee"}
                    </option>
                  )}
                  {managers.rows.map((m) => (
                    <option key={m.id} value={m.id}>
                      {displayName(m, "Team member")}
                      {profile && m.id === profile.id ? " (you)" : ""}
                      {m.role ? ` — ${m.role}` : ""}
                    </option>
                  ))}
                </select>
                {managers.loading && <p className="mt-1 text-xs text-slate-500">Loading managers…</p>}
                {managers.error && (
                  <p role="alert" className="mt-1 text-sm text-red-700">
                    Could not load managers: {managers.error}
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label htmlFor="owner-locked" className={label}>Assigned manager</label>
                <div className="relative">
                  <input
                    id="owner-locked" type="text" readOnly aria-readonly="true"
                    value={ownerName ?? "Unassigned"}
                    className={`${control} bg-slate-50 pr-11 text-slate-500`}
                  />
                  <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                </div>
                <p className="mt-1 text-xs text-slate-500">Only an admin can reassign the manager.</p>
              </div>
            )}

            {canAssignContractor ? (
              <div>
                <label htmlFor="contractor-id" className={label}>Assigned contractor (optional)</label>
                <select
                  id="contractor-id" name="contractor_id" className={control}
                  value={form.contractor_id} onChange={handleChange}
                  disabled={contractors.loading}
                >
                  <option value="">
                    {contractors.loading ? "Loading contractors…" : "No contractor assigned"}
                  </option>
                  {contractorMissing && (
                    <option value={form.contractor_id}>
                      {vendorName ? `${vendorName} (current)` : "Current contractor"}
                    </option>
                  )}
                  {contractors.rows.map((c) => (
                    <option key={c.id} value={c.id}>
                      {[c.company_name, c.contact_name].filter(Boolean).join(" — ") || "Contractor"}
                      {c.status && c.status !== "active" ? ` (${c.status})` : ""}
                    </option>
                  ))}
                </select>
                {contractors.error && (
                  <p role="alert" className="mt-1 text-sm text-red-700">
                    Could not load contractors: {contractors.error}
                  </p>
                )}
                {!form.contractor_id && vendorName && (
                  <p className="mt-1 text-xs text-slate-500">
                    Currently assigned vendor: {vendorName}. Selecting a contractor replaces it;
                    leaving this empty keeps it.
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label htmlFor="contractor-locked" className={label}>Assigned contractor</label>
                <div className="relative">
                  <input
                    id="contractor-locked" type="text" readOnly aria-readonly="true"
                    value={vendorName ?? "None assigned"}
                    className={`${control} bg-slate-50 pr-11 text-slate-500`}
                  />
                  <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                </div>
              </div>
            )}

            {isAdmin && (
              <div>
                <label htmlFor="client-id" className={label}>Client (optional)</label>
                <select
                  id="client-id" name="client_id" className={control}
                  value={form.client_id} onChange={handleChange}
                  disabled={clients.loading}
                >
                  <option value="">
                    {clients.loading ? "Loading clients…" : "No client linked"}
                  </option>
                  {linkedClientMissing && (
                    <option value={form.client_id}>Linked client (current)</option>
                  )}
                  {clients.rows.map((c) => (
                    <option key={c.id} value={c.id}>
                      {displayName(c, "Client")}
                    </option>
                  ))}
                </select>
                {clients.error && (
                  <p role="alert" className="mt-1 text-sm text-red-700">
                    Could not load clients: {clients.error}
                  </p>
                )}
              </div>
            )}
          </div>
        </Section>

        <Section title="Status" icon={<FileSignature className="h-5 w-5" aria-hidden="true" />}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="contract-status" className={label}>Contract status</label>
              <select
                id="contract-status" name="status" className={control}
                value={form.status} onChange={handleChange}
              >
                <option value="">Select</option>
                <option value="draft">Draft</option>
                <option value="active">Active</option>
                <option value="at_risk">At Risk</option>
                <option value="completed">Completed</option>
                <option value="closed">Closed</option>
                <option value="terminated">Terminated</option>
              </select>
            </div>
            {isAdmin && (
              <div>
                <label htmlFor="admin-status" className={label}>Admin stage</label>
                <select
                  id="admin-status" name="admin_status" className={control}
                  value={form.admin_status} onChange={handleChange}
                >
                  <option value="">Select</option>
                  <option value="awarded">Awarded</option>
                  <option value="active">Active</option>
                  <option value="completed">Completed</option>
                  <option value="closed">Closed</option>
                </select>
              </div>
            )}
          </div>
        </Section>

        <Section title="Attachments" icon={<Upload className="h-5 w-5" aria-hidden="true" />}>
          {attachmentsError && (
            <p role="alert" className="text-sm text-red-700">{attachmentsError}</p>
          )}
          {attachments.length > 0 ? (
            <ul className="space-y-2">
              {attachments.map((att) => (
                <li
                  key={att.path}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm"
                >
                  <span className="min-w-0 flex-1 break-all font-medium text-slate-800">{att.name}</span>
                  {att.size != null && (
                    <span className="text-xs text-slate-500">({Math.round(att.size / 1024)} KB)</span>
                  )}
                  {att.clientVisible !== null && (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${att.clientVisible ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                      {att.clientVisible ? "Client visible" : "Hidden from client"}
                    </span>
                  )}
                  {isAdmin && att.docId && att.clientVisible !== null && (
                    <button
                      type="button"
                      aria-pressed={att.clientVisible}
                      aria-label={`${att.clientVisible ? "Hide" : "Show"} ${att.name} ${att.clientVisible ? "from" : "to"} the client`}
                      disabled={attachmentBusy === att.path}
                      onClick={() => toggleAttachmentVisibility(att)}
                      className="inline-flex min-h-11 items-center px-2 font-semibold text-emerald-700 underline disabled:opacity-60"
                    >
                      {att.clientVisible ? "Hide from client" : "Show to client"}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={attachmentBusy === att.path}
                    onClick={() => openAttachment(att)}
                    className="inline-flex min-h-11 items-center px-2 font-semibold text-emerald-700 underline disabled:opacity-60"
                  >
                    Preview
                  </button>
                  {canSeeValues && (
                    <button
                      type="button"
                      disabled={attachmentBusy === att.path}
                      onClick={() => removeAttachment(att)}
                      className="inline-flex min-h-11 items-center px-2 font-semibold text-red-700 underline disabled:opacity-60"
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            !attachmentsError && (
              <p className="text-sm text-slate-500">No attachments on file yet.</p>
            )
          )}

          <p className="text-sm text-slate-500">
            Attachments are hidden from the client by default. An admin can
            show one to the client with “Show to client” above — it then
            appears in their portal and on signed contract links.
          </p>
          <div className="rounded-lg border border-dashed border-slate-400 p-4">
            <label htmlFor="contract-files" className="sr-only">Add contract attachments</label>
            <input
              ref={fileInputRef}
              id="contract-files"
              type="file"
              multiple
              onChange={(e) => setFiles(e.target.files ? Array.from(e.target.files) : [])}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={`${btnGhost} inline-flex min-h-11 items-center`}
            >
              Select files
            </button>
            {files.length > 0 ? (
              <ul className="mt-3 space-y-1 text-sm text-slate-700">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-all">{f.name}</span>
                    <span className="text-xs text-slate-500">({Math.round(f.size / 1024)} KB)</span>
                    <button
                      type="button"
                      aria-label={`Remove ${f.name}`}
                      onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                      className="inline-flex min-h-11 items-center px-2 font-semibold text-red-700 underline"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-slate-500">
                Add signed contract, award notice, scope, or purchase order (optional).
              </p>
            )}
            {isAdmin && files.length > 0 && (
              <label className="mt-3 flex min-h-11 items-center gap-2 text-sm font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={attachmentsClientVisible}
                  onChange={(e) => setAttachmentsClientVisible(e.target.checked)}
                  className="h-5 w-5"
                />
                Make these attachments visible to the client
              </label>
            )}
          </div>
        </Section>

        <Section title="Share document with client" icon={<Upload className="h-5 w-5" aria-hidden="true" />}>
          <p className="text-sm text-slate-500">
            Creates a client document on this contract and emails a secure
            link — no account needed, and it appears in their portal after signup.
          </p>
          {shareNotice && <p role="status" className="rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{shareNotice}</p>}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm font-semibold">Title
              <input className={`${input} mt-1 w-full`} value={shareDoc.title}
                onChange={(e) => setShareDoc({ ...shareDoc, title: e.target.value })}
                placeholder="e.g. Signed scope of work" />
            </label>
            <label className="block text-sm font-semibold">Document link (https)
              <input className={`${input} mt-1 w-full`} value={shareDoc.fileUrl} inputMode="url"
                onChange={(e) => setShareDoc({ ...shareDoc, fileUrl: e.target.value })}
                placeholder="https://…" />
            </label>
            <label className="block text-sm font-semibold">Client email
              <input className={`${input} mt-1 w-full`} value={shareDoc.email} type="email" autoComplete="email"
                onChange={(e) => setShareDoc({ ...shareDoc, email: e.target.value })}
                placeholder="client@example.com" />
            </label>
          </div>
          <button type="button" disabled={shareBusy || !shareDoc.title.trim() || !shareDoc.fileUrl.trim() || !shareDoc.email.trim()}
            onClick={shareDocumentWithClient} className={`${btnPrimary} min-h-11 w-full sm:w-auto`}>
            {shareBusy ? "Sharing…" : "Share document"}
          </button>
        </Section>

        <button
          type="submit"
          disabled={saving}
          className={`${btnPrimary} min-h-11 w-full py-3`}
        >
          {saving ? "Saving…" : "Save Changes"}
        </button>
        <p className="text-center">
          <Link href="/contracts" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
            Back to contracts
          </Link>
        </p>
      </form>
    </div>
  );
}

function Section({
  title, icon, children,
}: {
  title: string; icon: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className={card}>
      <h2 className="mb-2 flex items-center gap-2 border-b border-slate-200 pb-3 text-lg font-semibold text-[#0a1f44]">
        <span className="text-emerald-700">{icon}</span>
        {title}
      </h2>
      <div className="grid gap-4">{children}</div>
    </section>
  );
}
