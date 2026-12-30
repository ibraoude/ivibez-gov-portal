"use client";

// Proposals: government-contracting bid pipeline — solicitation, agency,
// NAICS, question + submission deadlines, status, estimated/awarded value.
// Visibility (0016): reads go through proposals_visible — admin sees all,
// manager/member only proposals assigned to them (owner_id), and
// estimated/awarded values are null for members (also hidden in the UI for
// anyone who is not owner/admin/manager). Owner names come from
// profiles_directory (no email/phone); only admin can (re)assign owner_id.
// Proposal files stay admin-only (0014): file controls are not rendered for
// manager/member and files are not even queried for them. Insert/update
// go through proposals_visible for ALL roles (0016 section 7 INSTEAD OF
// triggers — a member base-table UPDATE matches 0 rows, and the trigger
// preserves masked values). Delete stays on the base table: it is
// admin-only in the UI and the view DELETE trigger is admin-only too.
// org_id is taken from the signed-in profile on insert.
//
// Award & Kickoff (win flow): "won" is NOT a plain status save. Marking a
// proposal won (status select -> won + save, or the Mark won button inside
// the opened record) and already-won proposals with no linked contract
// open the full-width Award & Kickoff form below the grid, which POSTs to
// /api/proposals/[id]/win (Bearer session token, same pattern as
// sendToClient). The server flips status to won and creates/links the
// contract + CRM contact + quote. Payload/response are the snake_case
// API contract (lib/proposals/win-lose-input.ts, migration 0033):
// response { success, contract_id, quote_id, crm_contact_id,
// already_converted, ... } (camelCase aliases also read defensively).
// Manager assignment: the RPC makes the proposal owner the contract
// owner, so an admin's manager pick first updates proposals.owner_id. Duplicate conversion is prevented
// three ways: an existing contract is discovered via
// contracts_visible.source_proposal_id and replaces the form with a linked
// -records panel, the submit button locks while in flight / after success,
// and an alreadyConverted response is shown as the existing conversion.
// Only owner/admin/manager in admin view (canSeeValues) may win a proposal
// — employee/member and employee-view see no dollars and no win action;
// a manager only reaches assigned proposals (view-scoped) and canWin
// re-checks owner_id. Lost mirrors won: marking lost opens a Debrief
// form POSTing to /api/proposals/[id]/lose ({ ok } assumed), with the
// summary shown on the lost proposal; no-bid / withdrawn keep the plain
// save path. Kickoff captures delivery model (self-performed /
// subcontracted / mixed) + optional employee crew (employees table).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, btnGreen, btnGhost, btnPrimary, card,
  PageHeader, Stat, Badge, Empty, Field, money,
} from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";
import { notifyStatusEmail } from "@/lib/email/notify-client";
import { PAYMENT_TERMS } from "@/lib/contracts/contract-form";

type Proposal = {
  id: string;
  org_id: string | null;
  title: string;
  solicitation_number: string | null;
  agency: string | null;
  naics: string | null;
  due_at: string | null;
  questions_deadline: string | null;
  status: string;
  estimated_value: number | null;
  awarded_value: number | null;
  owner_id: string | null;
  // Migration 0020 client sharing (present only if proposals_visible
  // exposes them; used to prefill the Send-to-client prompt).
  client_email?: string | null;
  client_name?: string | null;
  // 0029 link column (present in proposals_visible since 0029).
  crm_contact_id?: string | null;
  submitted_at?: string | null;
  decision_at?: string | null;
  // Debrief columns, read defensively if/when proposals_visible exposes
  // them (lose-flow migration); absent pre-migration, summary then comes
  // from the just-submitted form held in local state.
  contract_id?: string | null;
  quote_id?: string | null;
  award_number?: string | null;
  award_date?: string | null;
  award_amount?: number | null;
  base_period_amount?: number | null;
  options_amount?: number | null;
  option_years?: number | null;
  period_start?: string | null;
  period_end?: string | null;
  contracting_officer_name?: string | null;
  contracting_officer_email?: string | null;
  contracting_officer_phone?: string | null;
  client_contact_name?: string | null;
  client_contact_email?: string | null;
  client_contact_phone?: string | null;
  place_of_performance?: string | null;
  payment_terms?: string | null;
  invoicing_frequency?: string | null;
  compliance_notes?: string | null;
  delivery_model?: string | null;
  lost_reason_category?: string | null;
  lost_reason_detail?: string | null;
  competitor_name?: string | null;
  winning_price?: number | null;
  our_price?: number | null;
  debrief_requested_at?: string | null;
  debrief_received_at?: string | null;
  lessons_learned?: string | null;
  follow_up_date?: string | null;
  recompete_date?: string | null;
  notes: string | null;
  source_url: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

type OwnerOption = {
  id: string; full_name: string | null; first_name: string | null;
  last_name: string | null; role: string | null;
};

type ProposalFile = {
  id: string;
  proposal_id: string;
  org_id: string | null;
  file_name: string;
  file_name_key: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
  uploaded_by: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type ContractorOption = {
  id: string; company_name: string | null; contact_name: string | null;
  status: string | null;
};

type CrewOption = {
  id: string; full_name: string | null; job_title: string | null;
  status: string | null;
};

/** Lost-proposal debrief summary (submitted form or discovered columns). */
type Debrief = {
  reason: string;
  reasonDetail: string | null;
  competitorName: string | null;
  winningPrice: number | null;
  submittedPrice: number | null;
  debriefRequestedAt: string | null;
  debriefReceivedAt: string | null;
  lessonsLearned: string | null;
  followUpDate: string | null;
  recompeteDate: string | null;
};

/** Contract already linked to a proposal (contracts_visible row subset). */
type LinkedContract = {
  id: string;
  contract_number: string | null;
  title: string | null;
  status: string | null;
  source_proposal_id: string | null;
  source_crm_contact_id?: string | null;
  crm_contact_id?: string | null;
  final_amount?: number | null;
};

/** Result of a win conversion (from the win API or link discovery). */
type Conversion = {
  contractId: string | null;
  quoteId: string | null;
  crmContactId: string | null;
  alreadyConverted: boolean;
  contract: LinkedContract | null;
  quote: {
    id: string; quote_number: string | null; status: string | null;
    amount: number | null;
  } | null;
  crm: {
    id: string; name: string | null; company: string | null;
    status: string | null; kind?: string | null;
  } | null;
};

const FILE_BUCKET = "proposal-files";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const FILE_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const fileExt = (name: string) =>
  name.trim().toLowerCase().split(".").pop() ?? "";
const fileKey = (name: string) => name.trim().toLowerCase();
/** Deterministic object name: re-uploading the same file name replaces it. */
const storageName = (name: string) =>
  fileKey(name).replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") ||
  "proposal-file";
function fmtBytes(v: number | null | undefined) {
  if (v == null) return "—";
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

const STATUSES = [
  "draft", "in_review", "submitted", "won", "lost", "no_bid", "withdrawn",
] as const;
// Still being worked — deadline alerts apply to these.
const ACTIONABLE = ["draft", "in_review"];
// Not yet decided — counts toward pipeline value.
const OPEN = ["draft", "in_review", "submitted"];

const DAY = 864e5;
const label = (s: string) => s.replaceAll("_", " ");

function fmtDateTime(v: string | null | undefined) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
}

function fmtDay(v: string | null | undefined) {
  if (!v) return "—";
  const d = new Date(v.length <= 10 ? `${v}T12:00:00` : v);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString(undefined, {
    month: "short", day: "numeric", year: "numeric",
  });
}
const shortId = (id: string | null | undefined) =>
  id ? `${id.slice(0, 8)}…` : "—";

/** ISO timestamp -> value for <input type="datetime-local"> (local time). */
function toLocalInput(v: string | null | undefined) {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function daysUntil(v: string | null | undefined, now: number) {
  if (!v) return null;
  const t = new Date(v).getTime();
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - now) / DAY);
}

const emptyForm = {
  title: "", solicitation_number: "", agency: "", naics: "",
  due_at: "", questions_deadline: "", status: "draft",
  estimated_value: "", awarded_value: "", owner_id: "",
  notes: "", source_url: "",
};

const INVOICING_CADENCES = [
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "semiannual", label: "Semi-annual" },
  { value: "annual", label: "Annual" },
  { value: "milestone", label: "Milestone / deliverable" },
  { value: "other", label: "Other / on completion (see compliance notes)" },
] as const;

const DELIVERY_MODELS = [
  { value: "self_performed", label: "Self-performed (our employees)" },
  { value: "subcontracted", label: "Subcontracted" },
  { value: "mixed", label: "Mixed (our crew + subcontractor)" },
] as const;

const emptyKickoff = {
  award_number: "", award_date: "", award_amount: "",
  base_amount: "", option_years: "", options_amount: "",
  period_start: "", period_end: "",
  agency: "", contact_name: "", contact_email: "", contact_phone: "",
  location: "", payment_terms: "Net 30", invoicing_cadence: "monthly",
  delivery_model: "subcontracted" as string,
  contractor_id: "", crew_employee_ids: [] as string[],
  manager_id: "", compliance_notes: "",
};
type KickoffForm = typeof emptyKickoff;

const LOSS_REASONS = [
  { value: "price", label: "Price — not competitive" },
  { value: "technical", label: "Technical approach" },
  { value: "past_performance", label: "Past performance / experience" },
  { value: "incumbent", label: "Incumbent advantage" },
  { value: "staffing", label: "Staffing / key personnel" },
  { value: "compliance", label: "Eligibility / compliance gate" },
  { value: "cancelled", label: "Solicitation cancelled / no award" },
  { value: "other", label: "Other" },
] as const;

const emptyDebrief = {
  reason: "", reason_detail: "", competitor_name: "",
  winning_price: "", submitted_price: "",
  debrief_requested_at: "", debrief_received_at: "",
  lessons_learned: "", follow_up_date: "", recompete_date: "",
};
type DebriefForm = typeof emptyDebrief;

const todayInput = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const numOrNull = (v: string) => {
  const n = Number(v);
  return v.trim() !== "" && Number.isFinite(n) ? n : null;
};

export default function ProposalsPage() {
  const { profile, loading } = useProfile();
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [owners, setOwners] = useState<OwnerOption[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<Proposal | null>(null);
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState<ProposalFile[]>([]);
  const [filesError, setFilesError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sendingToClientId, setSendingToClientId] = useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [now] = useState(() => Date.now());
  // Award & Kickoff state. linkedContracts: proposalId -> contract found
  // via contracts_visible.source_proposal_id (won rows only, values roles
  // only). conversions: proposalId -> win result / discovered links.
  const [linkedContracts, setLinkedContracts] = useState<Record<string, LinkedContract>>({});
  const [conversions, setConversions] = useState<Record<string, Conversion>>({});
  const [kickoffForId, setKickoffForId] = useState<string | null>(null);
  const [kickoff, setKickoff] = useState<KickoffForm>(emptyKickoff);
  const [kickoffError, setKickoffError] = useState("");
  const [kickoffFieldErrors, setKickoffFieldErrors] = useState<Partial<Record<keyof KickoffForm, string>>>({});
  const [submittingWin, setSubmittingWin] = useState(false);
  const winInFlight = useRef(false);
  const [contractors, setContractors] = useState<ContractorOption[]>([]);
  const [contractorsNote, setContractorsNote] = useState("");
  const [crew, setCrew] = useState<CrewOption[]>([]);
  const [crewNote, setCrewNote] = useState("");
  // Lost / debrief state (mirror of kickoff).
  const [debriefs, setDebriefs] = useState<Record<string, Debrief>>({});
  const [debriefForId, setDebriefForId] = useState<string | null>(null);
  const [debrief, setDebrief] = useState<DebriefForm>(emptyDebrief);
  const [debriefError, setDebriefError] = useState("");
  const [debriefFieldErrors, setDebriefFieldErrors] = useState<Partial<Record<keyof DebriefForm, string>>>({});
  const [submittingLose, setSubmittingLose] = useState(false);
  const loseInFlight = useRef(false);

  const isEmployee = profile?.role === "member";
  const canSeeValues = Boolean(profile?.canSeeValues); // owner/admin/manager, masked in employee view
  const isAdmin = Boolean(profile?.isAdmin);
  const orgId = profile?.org_id;

  const load = useCallback(async () => {
    let loaded: Proposal[] = [];
    try {
      const { data, error: err } = await supabase
        .from("proposals_visible")
        .select("*")
        .order("due_at", { ascending: true, nullsFirst: false });
      if (err) {
        setProposals([]);
        setError(err.message);
      } else {
        loaded = (data ?? []) as Proposal[];
        setProposals(loaded);
        setError("");
      }
    } catch (e) {
      setProposals([]);
      setError(e instanceof Error ? e.message : "Could not load proposals.");
    }
    // Linked contracts for won proposals (duplicate-conversion guard +
    // row/panel status). Values roles only: employee/member and
    // employee-view never query or see contract dollars/links here.
    // contracts_visible is itself scoped (admin all, manager own
    // contracts), so a manager may not see a contract owned by someone
    // else — the win API's alreadyConverted response is the backstop.
    const wonIds = loaded.filter((p) => p.status === "won").map((p) => p.id);
    if (!canSeeValues || wonIds.length === 0) {
      setLinkedContracts({});
    } else try {
      const { data, error: cerr } = await supabase
        .from("contracts_visible")
        .select("id,contract_number,title,status,source_proposal_id,source_crm_contact_id,crm_contact_id,final_amount")
        .in("source_proposal_id", wonIds)
        .order("created_at", { ascending: true });
      if (!cerr && data) {
        const map: Record<string, LinkedContract> = {};
        for (const c of data as LinkedContract[]) {
          if (c.source_proposal_id && !map[c.source_proposal_id]) {
            map[c.source_proposal_id] = c; // earliest contract wins
          }
        }
        setLinkedContracts(map);
      }
    } catch {
      /* link discovery is best-effort; win API still guards duplicates */
    }
    // Proposal files are admin-only (0014 RLS) — do not query or show file
    // names/controls to manager/member at all.
    if (!isAdmin) {
      setFiles([]);
      setFilesError("");
    } else try {
      const { data, error: ferr } = await supabase
        .from("proposal_files")
        .select("*")
        .order("file_name_key");
      if (ferr) {
        setFiles([]);
        setFilesError(ferr.message);
      } else {
        setFiles((data ?? []) as ProposalFile[]);
        setFilesError("");
      }
    } catch {
      setFiles([]);
    }
    // Owner names/picker: profiles_directory (names/roles only — base
    // profiles are self/admin-only under 0016, so manager/member cannot
    // read other people's profile rows or emails).
    try {
      let q = supabase
        .from("profiles_directory")
        .select("id,full_name,first_name,last_name,role");
      if (orgId) q = q.eq("org_id", orgId);
      const { data } = await q.order("full_name");
      if (data?.length) setOwners(data as OwnerOption[]);
    } catch {
      /* owner select falls back to the current user only */
    }
  }, [orgId, isAdmin, canSeeValues]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const ownerName = useCallback(
    (id: string | null) => {
      if (!id) return "—";
      if (profile && id === profile.id) return `${profile.displayName} (you)`;
      const person = owners.find((o) => o.id === id);
      return person ? displayName(person, "Team member") : "Team member";
    },
    [owners, profile]
  );

  const filesByProposal = useMemo(() => {
    const m = new Map<string, ProposalFile[]>();
    for (const f of files) {
      const list = m.get(f.proposal_id) ?? [];
      list.push(f);
      m.set(f.proposal_id, list);
    }
    return m;
  }, [files]);

  // --- Award & Kickoff helpers -------------------------------------------
  // Win action: owner/admin/manager in admin view only (canSeeValues is
  // false for member/employee and in employee view). Admin: any proposal.
  // Manager: assigned proposals only (the view already scopes the rows;
  // owner_id is re-checked so a stray row still cannot be won).
  const canWin = useCallback(
    (p: Proposal) =>
      canSeeValues && (isAdmin || (!!profile && p.owner_id === profile.id)),
    [canSeeValues, isAdmin, profile]
  );
  const conversionFor = useCallback(
    (p: Proposal): Conversion | null => {
      if (conversions[p.id]) return conversions[p.id];
      const linked = linkedContracts[p.id];
      if (!linked && !p.contract_id) return null;
      return {
        contractId: linked?.id ?? p.contract_id ?? null,
        quoteId: p.quote_id ?? null,
        crmContactId: p.crm_contact_id ?? linked?.crm_contact_id ??
          linked?.source_crm_contact_id ?? null,
        alreadyConverted: true, contract: linked ?? null, quote: null, crm: null,
      };
    },
    [conversions, linkedContracts]
  );
  const kickoffProposal = kickoffForId
    ? proposals.find((p) => p.id === kickoffForId) ?? null
    : null;

  /** Fill in contract / quote / CRM display details for a conversion. */
  const enrichConversion = useCallback(
    async (proposalId: string, base: Conversion) => {
      if (!canSeeValues) return;
      const next: Conversion = { ...base };
      try {
        if (next.contractId && !next.contract) {
          const { data } = await supabase.from("contracts_visible")
            .select("id,contract_number,title,status,source_proposal_id,source_crm_contact_id,crm_contact_id,final_amount")
            .eq("id", next.contractId).maybeSingle();
          if (data) next.contract = data as LinkedContract;
        }
        if (!next.crmContactId && next.contract) {
          next.crmContactId = next.contract.crm_contact_id ??
            next.contract.source_crm_contact_id ?? null;
        }
        if (next.quoteId) {
          const { data } = await supabase.from("client_quotes")
            .select("id,quote_number,status,amount")
            .eq("id", next.quoteId).maybeSingle();
          if (data) next.quote = data as Conversion["quote"];
        } else if (next.contractId) {
          // Quote detail lives on the contract; find the linked quote.
          const { data } = await supabase.from("client_quotes")
            .select("id,quote_number,status,amount")
            .eq("contract_id", next.contractId)
            .order("created_at", { ascending: true }).limit(1).maybeSingle();
          if (data) {
            next.quote = data as Conversion["quote"];
            next.quoteId = (data as { id: string }).id;
          }
        }
        if (next.crmContactId) {
          const { data } = await supabase.from("crm_contacts_visible")
            .select("id,name,company,status,kind")
            .eq("id", next.crmContactId).maybeSingle();
          if (data) next.crm = data as Conversion["crm"];
        }
      } catch {
        /* IDs alone still render as linked; detail fetch is best-effort */
      }
      setConversions((prev) => ({ ...prev, [proposalId]: next }));
      if (next.contract) {
        setLinkedContracts((prev) => ({ ...prev, [proposalId]: next.contract! }));
      }
    },
    [canSeeValues]
  );

  // Opening an already-won proposal: discover its conversion so the panel
  // shows linked contract/CRM/quote instead of offering kickoff again.
  const editingId = editing?.id ?? null;
  const editingStatus = editing?.status ?? null;
  useEffect(() => {
    if (!canSeeValues || !editingId || editingStatus !== "won") return;
    if (conversions[editingId]) return;
    const p = proposals.find((x) => x.id === editingId);
    if (!p) return;
    const linked = linkedContracts[editingId];
    if (linked || p.contract_id) {
      void enrichConversion(editingId, {
        contractId: linked?.id ?? p.contract_id ?? null,
        quoteId: p.quote_id ?? null,
        crmContactId: p.crm_contact_id ?? null,
        alreadyConverted: true, contract: linked ?? null, quote: null, crm: null,
      });
    }
    // conversions intentionally omitted: guard above + set inside enrich.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canSeeValues, editingId, editingStatus, linkedContracts, proposals, enrichConversion]);

  async function loadContractors() {
    if (!canSeeValues) return;
    try {
      const { data, error: err } = await supabase.from("contractors")
        .select("id,company_name,contact_name,status")
        .in("status", ["active", "onboarding"])
        .order("company_name");
      if (err) {
        setContractors([]);
        setContractorsNote("Contractor list could not load — assign a contractor later on the contract.");
      } else {
        setContractors((data ?? []) as ContractorOption[]);
        setContractorsNote(
          data?.length ? "" :
          "No active/onboarding contractors yet — assign one later on the contract.");
      }
    } catch {
      setContractors([]);
      setContractorsNote("Contractor list could not load — assign a contractor later on the contract.");
    }
  }

  /** Employee crew options (employees table, active only). Names/titles
   *  only — no pay data. Values roles only; employee view never queries. */
  async function loadCrew() {
    if (!canSeeValues) return;
    try {
      let q = supabase.from("employees")
        .select("id,full_name,job_title,status")
        .eq("status", "active").order("full_name");
      if (orgId) q = q.eq("org_id", orgId);
      const { data, error: err } = await q;
      if (err) {
        setCrew([]);
        setCrewNote("Employee list could not load — crew can be assigned on the contract after kickoff.");
      } else {
        setCrew((data ?? []) as CrewOption[]);
        setCrewNote(data?.length ? "" :
          "No active employees on file — crew can be assigned on the contract after kickoff.");
      }
    } catch {
      setCrew([]);
      setCrewNote("Employee list could not load — crew can be assigned on the contract after kickoff.");
    }
  }

  /** Open Award & Kickoff for a proposal, prefilled from the record (and
   *  from unsaved edit-form values when it is the opened record). */
  function openKickoff(
    p: Proposal,
    overrides?: { solicitation_number?: string; agency?: string; amount?: string }
  ) {
    if (!canWin(p) || conversionFor(p)) return;
    const fromForm = editing?.id === p.id;
    const amount = overrides?.amount ??
      (fromForm
        ? (form.awarded_value || form.estimated_value)
        : p.awarded_value ?? p.estimated_value);
    setKickoff({
      ...emptyKickoff,
      // Prefill from any award detail already stored (0033 columns),
      // then the proposal / unsaved form values.
      award_number: p.award_number ?? overrides?.solicitation_number ??
        (fromForm ? form.solicitation_number : p.solicitation_number) ?? "",
      award_date: (p.award_date ?? "").slice(0, 10) || todayInput(),
      award_amount: p.award_amount != null ? String(p.award_amount)
        : amount == null ? "" : String(amount),
      base_amount: p.base_period_amount == null ? "" : String(p.base_period_amount),
      option_years: p.option_years == null ? "" : String(p.option_years),
      options_amount: p.options_amount == null ? "" : String(p.options_amount),
      period_start: (p.period_start ?? "").slice(0, 10),
      period_end: (p.period_end ?? "").slice(0, 10),
      agency: overrides?.agency ??
        (fromForm ? form.agency : p.agency) ?? "",
      contact_name: p.contracting_officer_name ?? p.client_contact_name ??
        p.client_name ?? "",
      contact_email: p.contracting_officer_email ?? p.client_contact_email ??
        p.client_email ?? "",
      contact_phone: p.contracting_officer_phone ?? p.client_contact_phone ?? "",
      location: p.place_of_performance ?? "",
      payment_terms: p.payment_terms &&
        (PAYMENT_TERMS as readonly string[]).includes(p.payment_terms)
        ? p.payment_terms : "Net 30",
      invoicing_cadence: p.invoicing_frequency &&
        INVOICING_CADENCES.some((c) => c.value === p.invoicing_frequency)
        ? p.invoicing_frequency : "monthly",
      delivery_model: p.delivery_model &&
        DELIVERY_MODELS.some((m) => m.value === p.delivery_model)
        ? p.delivery_model : "subcontracted",
      compliance_notes: p.compliance_notes ?? "",
      // Manager defaults to the proposal owner only if they are actually
      // owner/admin/manager; an employee owner falls back to the admin.
      manager_id: isAdmin
        ? (p.owner_id && (p.owner_id === profile?.id ||
            owners.some((o) => o.id === p.owner_id &&
              ["owner", "admin", "manager"].includes(o.role ?? "")))
            ? p.owner_id : (profile?.id ?? ""))
        : (profile?.id ?? ""),
    });
    setKickoffError("");
    setKickoffFieldErrors({});
    setKickoffForId(p.id);
    setDebriefForId(null);
    void loadContractors();
    void loadCrew();
    window.setTimeout(() => {
      document.getElementById("award-kickoff-panel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      document.getElementById("kickoff-award-number")?.focus();
    }, 60);
  }

  async function submitWin(e: React.FormEvent) {
    e.preventDefault();
    const p = kickoffProposal;
    if (!p || winInFlight.current) return; // double-submit guard
    if (!canWin(p)) {
      setKickoffError("Only an admin, or the manager assigned to this proposal, can complete Award & Kickoff.");
      return;
    }
    if (conversionFor(p)) {
      setKickoffError("This proposal is already converted — open the linked contract instead of converting again.");
      setKickoffForId(null);
      return;
    }
    const errs: Partial<Record<keyof KickoffForm, string>> = {};
    if (!kickoff.award_number.trim()) errs.award_number = "Award / contract number is required.";
    if (!kickoff.award_date) errs.award_date = "Award date is required.";
    const awardAmount = numOrNull(kickoff.award_amount);
    if (awardAmount == null || awardAmount <= 0) errs.award_amount = "Enter the awarded amount (more than $0).";
    for (const k of ["base_amount", "options_amount"] as const) {
      const v = numOrNull(kickoff[k]);
      if (kickoff[k].trim() && (v == null || v < 0)) errs[k] = "Enter an amount of $0 or more.";
    }
    const optionYears = numOrNull(kickoff.option_years);
    if (kickoff.option_years.trim() &&
        (optionYears == null || optionYears < 0 || !Number.isInteger(optionYears))) {
      errs.option_years = "Whole number of option years (0 or more).";
    }
    if (!kickoff.period_start) errs.period_start = "Period start is required.";
    if (!kickoff.period_end) errs.period_end = "Period end is required.";
    if (kickoff.period_start && kickoff.period_end &&
        kickoff.period_end < kickoff.period_start) {
      errs.period_end = "Period end must be on or after the period start.";
    }
    if (!kickoff.contact_name.trim()) errs.contact_name = "Agency / client contact name is required.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(kickoff.contact_email.trim())) {
      errs.contact_email = "Enter a valid contact email — it becomes the CRM / client contact.";
    }
    // Contractor is optional when self-performed; subcontracted/mixed
    // must name the contractor when a contractor list is available
    // (if none exist/load, kickoff still proceeds and assignment happens
    // on the contract — see contractorsNote).
    if (kickoff.delivery_model !== "self_performed" &&
        !kickoff.contractor_id && contractors.length > 0) {
      errs.contractor_id = "Choose the subcontractor, or switch delivery model to Self-performed.";
    }
    setKickoffFieldErrors(errs);
    if (Object.keys(errs).length) {
      setKickoffError("Fix the highlighted fields, then complete Award & Kickoff.");
      return;
    }
    setKickoffError("");
    winInFlight.current = true;
    setSubmittingWin(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Sign in again to complete Award & Kickoff.");
      // Manager assignment: the win RPC makes the proposal owner the
      // contract owner, and the API has no manager field — so an admin
      // picking a different manager (or correcting the agency) first
      // updates the proposal row, then converts. Abort before any
      // conversion if that update is refused.
      const prePatch: Record<string, unknown> = {};
      if (isAdmin && kickoff.manager_id && kickoff.manager_id !== p.owner_id) {
        prePatch.owner_id = kickoff.manager_id;
      }
      if (kickoff.agency.trim() && kickoff.agency.trim() !== (p.agency ?? "")) {
        prePatch.agency = kickoff.agency.trim();
      }
      if (Object.keys(prePatch).length) {
        const { data: patched, error: patchErr } = await supabase
          .from("proposals_visible").update(prePatch).eq("id", p.id).select("id");
        if (patchErr || !patched?.length) {
          throw new Error(
            "Could not save the manager/agency assignment on the proposal" +
            (patchErr ? ` (${patchErr.message})` : "") +
            " — nothing was converted. Your entries are kept; retry.");
        }
      }
      const res = await fetch(`/api/proposals/${p.id}/win`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        // Snake_case keys are the API contract (lib/proposals/
        // win-lose-input.ts); unknown keys are ignored server-side.
        body: JSON.stringify({
          award_number: kickoff.award_number.trim(),
          award_date: kickoff.award_date,
          award_amount: awardAmount,
          base_period_amount: numOrNull(kickoff.base_amount),
          option_years: optionYears,
          options_amount: numOrNull(kickoff.options_amount),
          period_start: kickoff.period_start,
          period_end: kickoff.period_end,
          contracting_officer_name: kickoff.contact_name.trim(),
          contracting_officer_email: kickoff.contact_email.trim().toLowerCase(),
          contracting_officer_phone: kickoff.contact_phone.trim() || null,
          client_contact_name: kickoff.contact_name.trim(),
          client_contact_email: kickoff.contact_email.trim().toLowerCase(),
          client_contact_phone: kickoff.contact_phone.trim() || null,
          place_of_performance: kickoff.location.trim() || null,
          payment_terms: kickoff.payment_terms,
          invoicing_frequency: kickoff.invoicing_cadence,
          delivery_model: kickoff.delivery_model,
          contractor_id: kickoff.contractor_id || null,
          crew_employee_ids: kickoff.delivery_model === "subcontracted"
            ? [] : kickoff.crew_employee_ids,
          compliance_notes: kickoff.compliance_notes.trim() || null,
        }),
      });
      const data = await res.json().catch(() => null);
      const contractId = data?.contractId ?? data?.contract_id ?? null;
      const quoteId = data?.quoteId ?? data?.quote_id ?? null;
      const crmContactId = data?.crmContactId ?? data?.crm_contact_id ?? null;
      const alreadyConverted = Boolean(data?.alreadyConverted ?? data?.already_converted);
      if (!res.ok || data?.ok === false || data?.success === false) {
        // 409 + ids = someone already converted it: show that conversion
        // instead of erroring or creating a duplicate.
        if ((res.status === 409 || alreadyConverted) && contractId) {
          const conv: Conversion = {
            contractId, quoteId, crmContactId, alreadyConverted: true,
            contract: null, quote: null, crm: null,
          };
          setConversions((prev) => ({ ...prev, [p.id]: conv }));
          setKickoffForId(null);
          setNotice(`“${p.title}” was already converted — showing the existing contract, CRM contact and quote. No duplicate was created.`);
          void enrichConversion(p.id, conv);
          load();
          return;
        }
        if (res.status === 404 || res.status === 405 || res.status === 503 || !data) {
          throw new Error(
            (data?.error ? `${data.error} ` : "") +
            "Award & Kickoff is not available yet in this environment — the win API (POST /api/proposals/[id]/win) or migration 0033 is not deployed. " +
            (p.status === "won"
              ? "This proposal stays won with no contract until it is deployed; your entries below are kept so you can retry."
              : "This proposal was NOT marked won and no contract was created; your entries below are kept so you can retry after it is deployed.")
          );
        }
        throw new Error(data?.error || data?.message ||
          `Award & Kickoff failed (${res.status}). Nothing was converted — check the entries and retry.`);
      }
      const conv: Conversion = {
        contractId, quoteId, crmContactId, alreadyConverted,
        contract: null, quote: null, crm: null,
      };
      setConversions((prev) => ({ ...prev, [p.id]: conv }));
      setKickoffForId(null);
      setProposals((prev) => prev.map((x) => x.id === p.id
        ? { ...x, status: "won", awarded_value: awardAmount,
            contract_id: contractId ?? x.contract_id,
            quote_id: quoteId ?? x.quote_id,
            crm_contact_id: crmContactId ?? x.crm_contact_id }
        : x));
      if (editing?.id === p.id) {
        setEditing((prev) => prev ? { ...prev, status: "won", awarded_value: awardAmount } : prev);
        setForm((f) => ({ ...f, status: "won", awarded_value: String(awardAmount) }));
      }
      setNotice(alreadyConverted
        ? `“${p.title}” was already converted — showing the existing contract, CRM contact and quote. No duplicate was created.`
        : contractId
          ? `Award & Kickoff complete for “${p.title}” — contract, CRM contact and quote are linked below.`
          : `Award & Kickoff saved for “${p.title}”, but the win API returned no contract id — reload to check the linked contract before retrying.`);
      setError("");
      void enrichConversion(p.id, conv);
      load();
    } catch (err) {
      setKickoffError(err instanceof Error ? err.message :
        "Award & Kickoff failed. Nothing was converted — your entries are kept; retry.");
    } finally {
      winInFlight.current = false;
      setSubmittingWin(false);
    }
  }

  // --- Lost / debrief helpers --------------------------------------------
  // Same gate as win (dollars + outcome actions): admin any, manager
  // assigned only, employee/employee-view none.
  const canMarkOutcome = canWin;
  const debriefProposal = debriefForId
    ? proposals.find((p) => p.id === debriefForId) ?? null
    : null;
  const debriefFor = useCallback(
    (p: Proposal): Debrief | null => {
      if (debriefs[p.id]) return debriefs[p.id];
      const reason = p.lost_reason_category ?? null;
      const competitor = p.competitor_name ?? null;
      if (!reason && !competitor && p.winning_price == null &&
          !p.lessons_learned && !p.debrief_requested_at &&
          !p.debrief_received_at && !p.recompete_date) return null;
      return {
        reason: reason ?? "", reasonDetail: p.lost_reason_detail ?? null,
        competitorName: competitor,
        winningPrice: p.winning_price ?? null,
        submittedPrice: p.our_price ?? null,
        debriefRequestedAt: p.debrief_requested_at ?? null,
        debriefReceivedAt: p.debrief_received_at ?? null,
        lessonsLearned: p.lessons_learned ?? null,
        followUpDate: p.follow_up_date ?? null,
        recompeteDate: p.recompete_date ?? null,
      };
    },
    [debriefs]
  );

  function openDebrief(p: Proposal, overrides?: { submittedPrice?: string }) {
    if (!canMarkOutcome(p) || conversionFor(p)) return;
    const existing = debriefFor(p);
    const fromForm = editing?.id === p.id;
    setDebrief({
      ...emptyDebrief,
      reason: existing?.reason ?? "",
      reason_detail: existing?.reasonDetail ?? "",
      competitor_name: existing?.competitorName ?? "",
      winning_price: existing?.winningPrice == null ? "" : String(existing.winningPrice),
      submitted_price: overrides?.submittedPrice ??
        (existing?.submittedPrice != null ? String(existing.submittedPrice)
          : fromForm ? (form.estimated_value || "")
          : p.estimated_value == null ? "" : String(p.estimated_value)),
      debrief_requested_at: (existing?.debriefRequestedAt ?? "").slice(0, 10),
      debrief_received_at: (existing?.debriefReceivedAt ?? "").slice(0, 10),
      lessons_learned: existing?.lessonsLearned ?? "",
      follow_up_date: (existing?.followUpDate ?? "").slice(0, 10),
      recompete_date: (existing?.recompeteDate ?? "").slice(0, 10),
    });
    setDebriefError("");
    setDebriefFieldErrors({});
    setDebriefForId(p.id);
    setKickoffForId(null);
    window.setTimeout(() => {
      document.getElementById("loss-debrief-panel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      document.getElementById("debrief-reason")?.focus();
    }, 60);
  }

  async function submitLose(e: React.FormEvent) {
    e.preventDefault();
    const p = debriefProposal;
    if (!p || loseInFlight.current) return;
    if (!canMarkOutcome(p)) {
      setDebriefError("Only an admin, or the manager assigned to this proposal, can record the loss debrief.");
      return;
    }
    if (conversionFor(p)) {
      setDebriefError("This proposal is converted to a contract — it cannot be marked lost.");
      setDebriefForId(null);
      return;
    }
    const errs: Partial<Record<keyof DebriefForm, string>> = {};
    if (!debrief.reason) errs.reason = "Choose the main reason we lost.";
    for (const k of ["winning_price", "submitted_price"] as const) {
      const v = numOrNull(debrief[k]);
      if (debrief[k].trim() && (v == null || v < 0)) errs[k] = "Enter an amount of $0 or more.";
    }
    if (debrief.debrief_requested_at && debrief.debrief_received_at &&
        debrief.debrief_received_at < debrief.debrief_requested_at) {
      errs.debrief_received_at = "Received date must be on or after the requested date.";
    }
    setDebriefFieldErrors(errs);
    if (Object.keys(errs).length) {
      setDebriefError("Fix the highlighted fields, then save the debrief.");
      return;
    }
    setDebriefError("");
    loseInFlight.current = true;
    setSubmittingLose(true);
    const summary: Debrief = {
      reason: debrief.reason,
      reasonDetail: debrief.reason_detail.trim() || null,
      competitorName: debrief.competitor_name.trim() || null,
      winningPrice: numOrNull(debrief.winning_price),
      submittedPrice: numOrNull(debrief.submitted_price),
      debriefRequestedAt: debrief.debrief_requested_at || null,
      debriefReceivedAt: debrief.debrief_received_at || null,
      lessonsLearned: debrief.lessons_learned.trim() || null,
      followUpDate: debrief.follow_up_date || null,
      recompeteDate: debrief.recompete_date || null,
    };
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Sign in again to save the debrief.");
      const res = await fetch(`/api/proposals/${p.id}/lose`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          lost_reason_category: summary.reason,
          lost_reason_detail: summary.reasonDetail,
          competitor_name: summary.competitorName,
          winning_price: summary.winningPrice,
          our_price: summary.submittedPrice,
          debrief_requested_at: summary.debriefRequestedAt,
          debrief_received_at: summary.debriefReceivedAt,
          lessons_learned: summary.lessonsLearned,
          follow_up_date: summary.followUpDate,
          recompete_date: summary.recompeteDate,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false || data?.success === false) {
        if (res.status === 404 || res.status === 405 || res.status === 503 || !data) {
          throw new Error(
            (data?.error ? `${data.error} ` : "") +
            "The loss debrief is not available yet in this environment — the lose API (POST /api/proposals/[id]/lose) or migration 0033 is not deployed. " +
            (p.status === "lost"
              ? "This proposal stays lost; the debrief below was NOT saved and your entries are kept so you can retry."
              : "This proposal was NOT marked lost and the debrief was not saved; your entries below are kept so you can retry after it is deployed.")
          );
        }
        throw new Error(data?.error || data?.message ||
          `Saving the debrief failed (${res.status}). Nothing was changed — check the entries and retry.`);
      }
      setDebriefs((prev) => ({ ...prev, [p.id]: summary }));
      setDebriefForId(null);
      setProposals((prev) => prev.map((x) => x.id === p.id ? { ...x, status: "lost" } : x));
      if (editing?.id === p.id) {
        setEditing((prev) => prev ? { ...prev, status: "lost" } : prev);
        setForm((f) => ({ ...f, status: "lost" }));
      }
      setNotice(data?.already_recorded
        ? `“${p.title}” debrief updated — summary below.`
        : `“${p.title}” marked lost — debrief saved below.`);
      setError("");
      load();
    } catch (err) {
      setDebriefError(err instanceof Error ? err.message :
        "Saving the debrief failed. Nothing was changed — your entries are kept; retry.");
    } finally {
      loseInFlight.current = false;
      setSubmittingLose(false);
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proposals
      .filter((p) => statusFilter === "all" || p.status === statusFilter)
      .filter(
        (p) =>
          !q ||
          [p.title, p.solicitation_number, p.agency, p.naics]
            .some((v) => v?.toLowerCase().includes(q)) ||
          (filesByProposal.get(p.id) ?? []).some((f) =>
            f.file_name.toLowerCase().includes(q)
          )
      )
      .sort((a, b) => {
        const ta = a.due_at ? new Date(a.due_at).getTime() : Infinity;
        const tb = b.due_at ? new Date(b.due_at).getTime() : Infinity;
        return ta - tb;
      });
  }, [proposals, search, statusFilter, filesByProposal]);

  const stats = useMemo(() => {
    const won = proposals.filter((p) => p.status === "won").length;
    const lost = proposals.filter((p) => p.status === "lost").length;
    const decided = won + lost;
    return {
      won,
      lost,
      winRate: decided ? `${Math.round((won / decided) * 100)}%` : "—",
      pipeline: proposals
        .filter((p) => OPEN.includes(p.status))
        .reduce((s, p) => s + Number(p.estimated_value ?? 0), 0),
      open: proposals.filter((p) => OPEN.includes(p.status)).length,
    };
  }, [proposals]);

  // Deadline alerts: actionable proposals due within 7 days (incl. overdue),
  // plus actionable proposals whose questions deadline has already passed.
  const alerts = useMemo(
    () =>
      proposals
        .filter((p) => ACTIONABLE.includes(p.status))
        .map((p) => ({
          p,
          dueIn: daysUntil(p.due_at, now),
          questionsPassed:
            !!p.questions_deadline &&
            new Date(p.questions_deadline).getTime() < now,
        }))
        .filter(
          (a) => (a.dueIn !== null && a.dueIn <= 7) || a.questionsPassed
        )
        .sort((a, b) => (a.dueIn ?? Infinity) - (b.dueIn ?? Infinity)),
    [proposals, now]
  );

  function startEdit(p: Proposal) {
    if (kickoffForId && kickoffForId !== p.id) setKickoffForId(null);
    if (debriefForId && debriefForId !== p.id) setDebriefForId(null);
    setEditing(p);
    setForm({
      title: p.title ?? "",
      solicitation_number: p.solicitation_number ?? "",
      agency: p.agency ?? "",
      naics: p.naics ?? "",
      due_at: toLocalInput(p.due_at),
      questions_deadline: toLocalInput(p.questions_deadline),
      status: p.status ?? "draft",
      estimated_value: p.estimated_value == null ? "" : String(p.estimated_value),
      awarded_value: p.awarded_value == null ? "" : String(p.awarded_value),
      owner_id: p.owner_id ?? "",
      notes: p.notes ?? "",
      source_url: p.source_url ?? "",
    });
    setNotice("");
  }

  function resetForm() {
    setEditing(null);
    setForm(emptyForm);
    setStagedFiles([]);
    setKickoffForId(null);
    setKickoffError("");
    setKickoffFieldErrors({});
    setDebriefForId(null);
    setDebriefError("");
    setDebriefFieldErrors({});
  }

  function openFilesPanel(p: Proposal) {
    setSelectedId(p.id);
    // Panel renders below the table/form — bring it into view (mobile too).
    window.setTimeout(() => {
      document.getElementById("proposal-files-panel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    if (!form.title.trim()) { setError("Title is required."); return; }
    // Won/lost transitions are NOT plain saves: edits are saved first with
    // the status unchanged (new proposals as "submitted"), then the
    // Award & Kickoff / Debrief form flips the status via its API.
    // No-bid / withdrawn / other statuses keep the plain path below.
    const outcomeTransition =
      (form.status === "won" || form.status === "lost") &&
      editing?.status !== form.status
        ? form.status : null;
    if (outcomeTransition) {
      if (!canSeeValues) {
        setError(`Only an admin, or the manager assigned to this proposal, can mark it ${outcomeTransition}. Your other edits were not saved.`);
        return;
      }
      if (editing && !canMarkOutcome(editing)) {
        setError(`This proposal is not assigned to you, so you cannot mark it ${outcomeTransition}.`);
        return;
      }
      if (editing && conversionFor(editing)) {
        setError("This proposal is already converted to a contract — its status is locked.");
        return;
      }
    }
    if (editing && conversionFor(editing) && form.status !== "won") {
      setError("This proposal is already converted to a contract — its status is locked to won.");
      return;
    }
    if (!canSeeValues && editing &&
        (editing.status === "won" || editing.status === "lost") &&
        form.status !== editing.status) {
      setError(`Only an admin, or the manager assigned to this proposal, can change a ${editing.status} proposal's status.`);
      return;
    }
    const effectiveStatus = outcomeTransition
      ? (editing?.status ?? "submitted") : form.status;
    const payload: Record<string, unknown> = {
      org_id: profile.org_id,
      title: form.title.trim(),
      solicitation_number: form.solicitation_number.trim() || null,
      agency: form.agency.trim() || null,
      naics: form.naics.trim() || null,
      due_at: form.due_at ? new Date(form.due_at).toISOString() : null,
      questions_deadline: form.questions_deadline
        ? new Date(form.questions_deadline).toISOString()
        : null,
      status: effectiveStatus,
      notes: form.notes.trim() || null,
      source_url: form.source_url.trim() || null,
    };
    if (canSeeValues) {
      payload.estimated_value = form.estimated_value ? Number(form.estimated_value) : null;
      payload.awarded_value = form.awarded_value ? Number(form.awarded_value) : null;
    } else if (!editing) {
      // Member insert must carry null values (0016). On update the keys are
      // omitted entirely so the masked nulls from the view cannot wipe the
      // real values stored on the base row.
      payload.estimated_value = null;
      payload.awarded_value = null;
    }
    if (isAdmin) {
      payload.owner_id = form.owner_id || profile.id;
    } else if (!editing) {
      payload.owner_id = profile.id; // manager/member own what they create
    }
    // Non-admin update: owner_id omitted — only admin reassigns.
    setSaving(true);
    try {
      let savedId = editing?.id ?? null;
      if (editing) {
        const { data: updatedRows, error: err } = await supabase
          .from("proposals_visible").update(payload).eq("id", editing.id).select("id");
        if (err) { setError(err.message); return; }
        if (!updatedRows?.length) { setError("That proposal is not assigned to you, so it was not updated."); return; }
      } else {
        const { data: inserted, error: err } = await supabase
          .from("proposals_visible")
          .insert({ ...payload, created_by: profile.id })
          .select("id").single();
        if (err) { setError(err.message); return; }
        savedId = inserted?.id ?? null;
      }
      // Email the proposal owner on a status change (server re-reads
      // the row and skips self/draft; no values in the email). Won/lost
      // transitions notify from their API flow, not this pre-save.
      if (savedId && effectiveStatus !== (editing?.status ?? "draft")) {
        notifyStatusEmail("proposal", savedId);
      }
      const staged = stagedFiles;
      if (staged.length && savedId && isAdmin) {
        const dt = new DataTransfer();
        staged.forEach((f) => dt.items.add(f));
        await uploadFiles(
          { id: savedId, org_id: profile.org_id } as Proposal, dt.files);
      }
      if (outcomeTransition && savedId) {
        // Keep the record open and hand off to kickoff/debrief. The
        // proposal is only marked won/lost when that form succeeds.
        const saved: Proposal = {
          ...(editing ?? ({} as Proposal)),
          id: savedId, org_id: profile.org_id, title: form.title.trim(),
          solicitation_number: form.solicitation_number.trim() || null,
          agency: form.agency.trim() || null,
          naics: form.naics.trim() || null, status: effectiveStatus,
          estimated_value: form.estimated_value ? Number(form.estimated_value) : null,
          awarded_value: form.awarded_value ? Number(form.awarded_value) : null,
          owner_id: isAdmin ? (form.owner_id || profile.id)
            : (editing?.owner_id ?? profile.id),
          client_name: editing?.client_name ?? null,
          client_email: editing?.client_email ?? null,
          crm_contact_id: editing?.crm_contact_id ?? null,
          notes: form.notes.trim() || null,
          source_url: form.source_url.trim() || null,
          due_at: editing?.due_at ?? null,
          questions_deadline: editing?.questions_deadline ?? null,
        };
        setEditing(saved);
        setForm((f) => ({ ...f, status: effectiveStatus }));
        setStagedFiles([]);
        setError("");
        setNotice(outcomeTransition === "won"
          ? `“${saved.title}” saved. Complete Award & Kickoff below — it is marked won only when kickoff succeeds.`
          : `“${saved.title}” saved. Complete the loss debrief below — it is marked lost only when the debrief is saved.`);
        await load();
        if (outcomeTransition === "won") {
          openKickoff(saved, {
            solicitation_number: form.solicitation_number,
            agency: form.agency,
            amount: form.awarded_value || form.estimated_value,
          });
        } else {
          openDebrief(saved, { submittedPrice: form.estimated_value });
        }
        return;
      }
      setNotice(editing ? `“${form.title.trim()}” updated.` : `“${form.title.trim()}” added.`);
      resetForm();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save proposal.");
    } finally {
      setSaving(false);
    }
  }


  // Signed-link parity: email the client a secure view/approve link
  // (/api/access/send, migration 0020) — no client account needed.
  // The server authorizes (owner/admin/manager, same org), stamps
  // proposals.client_email, and logs the email with the token scrubbed.
  async function sendToClient(p: Proposal) {
    const entered = window.prompt(
      `Send a secure view-and-approve link for "${p.title}" to which client email? The client does not need an account.`,
      p.client_email ?? ""
    );
    if (entered === null) return;
    const email = entered.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Enter a valid client email address to send the proposal link.");
      return;
    }
    setSendingToClientId(p.id);
    setError("");
    setNotice("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Sign in again to send the proposal link.");
      const res = await fetch("/api/access/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          resourceType: "proposal",
          resourceId: p.id,
          email,
          name: p.client_name ?? undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not send the proposal link.");
      if (data?.emailStatus === "sent") {
        setNotice(`Secure proposal link sent to ${email}.`);
      } else if (data?.emailStatus === "not_configured") {
        setError("The link was created, but email is not configured in this environment, so nothing was sent. See the Email Log.");
      } else {
        setError(`The link was created, but the email to ${email} failed. See the Email Log, then try again.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the proposal link.");
    } finally {
      setSendingToClientId(null);
    }
  }

  async function uploadFiles(p: Proposal, picked: FileList | null) {
    if (!picked?.length || !profile) return;
    // No client-side admin gate: RLS (platform admin or org owner/admin)
    // decides; a denial surfaces as a clear per-file error below.
    const orgId = p.org_id ?? profile.org_id;
    if (!orgId) { setError("This proposal has no organization."); return; }
    // Same name picked twice in one batch: keep the last, upload once.
    const byKey = new Map<string, File>();
    for (const f of Array.from(picked)) byKey.set(fileKey(f.name), f);
    const existing = new Set(
      (filesByProposal.get(p.id) ?? []).map((f) => f.file_name_key)
    );
    setUploading(true);
    setError("");
    const done: string[] = [];
    const replaced: string[] = [];
    const failed: string[] = [];
    try {
      for (const file of byKey.values()) {
        const ext = fileExt(file.name);
        if (!FILE_TYPES[ext]) {
          failed.push(`${file.name} (only Word, Excel or PDF)`);
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          failed.push(`${file.name} (over 25 MB)`);
          continue;
        }
        if (file.size === 0) {
          failed.push(`${file.name} (empty file)`);
          continue;
        }
        const path = `${orgId}/${p.id}/${storageName(file.name)}`;
        const { error: upErr } = await supabase.storage
          .from(FILE_BUCKET)
          .upload(path, file, {
            upsert: true, // same name replaces, never duplicates
            contentType: FILE_TYPES[ext],
            cacheControl: "3600",
          });
        if (upErr) {
          failed.push(`${file.name} (${/row-level security|permission|policy/i.test(upErr.message) ? 'upload denied — only platform admin or org owner/admin, and migration 0014 must be run in this Supabase project' : upErr.message})`);
          continue;
        }
        const { error: dbErr } = await supabase
          .from("proposal_files")
          .upsert(
            {
              proposal_id: p.id,
              org_id: orgId,
              file_name: file.name.trim(),
              file_name_key: fileKey(file.name),
              storage_path: path,
              mime_type: FILE_TYPES[ext],
              size_bytes: file.size,
              uploaded_by: profile.id,
            },
            { onConflict: "proposal_id,file_name_key" }
          );
        if (dbErr) {
          failed.push(`${file.name} (${dbErr.message})`);
          continue;
        }
        (existing.has(fileKey(file.name)) ? replaced : done).push(file.name);
      }
    } finally {
      setUploading(false);
    }
    const parts: string[] = [];
    if (done.length) parts.push(`Uploaded: ${done.join(", ")}`);
    if (replaced.length) parts.push(`Replaced: ${replaced.join(", ")}`);
    if (parts.length) setNotice(parts.join(". ") + ".");
    if (failed.length) setError(`Could not upload: ${failed.join("; ")}`);
    load();
  }

  async function openFile(f: ProposalFile, download: boolean) {
    const { data, error: err } = await supabase.storage
      .from(FILE_BUCKET)
      .createSignedUrl(f.storage_path, 3600, {
        download: download ? f.file_name : undefined,
      });
    if (err || !data?.signedUrl) {
      setError(err?.message ?? "Could not open that file.");
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  async function deleteFile(f: ProposalFile) {
    if (!window.confirm(`Delete file “${f.file_name}”? This cannot be undone.`))
      return;
    const { error: rmErr } = await supabase.storage
      .from(FILE_BUCKET)
      .remove([f.storage_path]);
    if (rmErr) { setError(rmErr.message); return; }
    const { error: err } = await supabase
      .from("proposal_files").delete().eq("id", f.id);
    if (err) { setError(err.message); return; }
    setNotice(`“${f.file_name}” deleted.`);
    load();
  }

  async function remove(p: Proposal) {
    // Admin only: proposal files are admin-only, so a manager delete would
    // orphan uploaded files it cannot see or remove.
    if (!profile?.isAdmin) return;
    const pFiles = filesByProposal.get(p.id) ?? [];
    if (!window.confirm(
      `Delete proposal “${p.title}”${pFiles.length ? ` and its ${pFiles.length} uploaded file(s)` : ""}? This cannot be undone.`
    )) return;
    if (pFiles.length) {
      await supabase.storage.from(FILE_BUCKET)
        .remove(pFiles.map((f) => f.storage_path));
    }
    const { error: err } = await supabase.from("proposals").delete().eq("id", p.id);
    if (err) { setError(err.message); return; }
    if (editing?.id === p.id) resetForm();
    if (selectedId === p.id) setSelectedId(null);
    setNotice(`“${p.title}” deleted.`);
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  const tableMissing =
    /does not exist|schema cache|relation .*proposals/i.test(error);
  const editingConversion = editing ? conversionFor(editing) : null;
  const editingDebrief = editing ? debriefFor(editing) : null;
  const formOutcome =
    (form.status === "won" || form.status === "lost") &&
    editing?.status !== form.status ? form.status : null;
  const managerOptions = owners.filter((o) =>
    ["owner", "admin", "manager"].includes(o.role ?? ""));

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Proposals"
        sub={canSeeValues
          ? "Bid pipeline: solicitations, deadlines, status and estimated value. Sorted by due date."
          : "Proposals assigned to you: solicitations, deadlines and status. Sorted by due date."}
      />

      {error && (
        <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
          {tableMissing
            ? " — the proposals table is not in this Supabase project yet; apply the proposals migration, then reload."
            : ""}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {alerts.length > 0 && (
        <section
          aria-label="Proposal deadline alerts"
          className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3"
        >
          <h2 className="text-sm font-bold text-amber-900">
            Deadline alerts ({alerts.length})
          </h2>
          <ul className="mt-2 space-y-1 text-sm text-amber-900">
            {alerts.map(({ p, dueIn, questionsPassed }) => (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-[#0a1f44]">{p.title}</span>
                {p.agency && <span className="text-slate-600">{p.agency}</span>}
                {dueIn !== null && dueIn <= 7 && (
                  <span className={dueIn <= 3 ? "font-bold text-red-700" : "font-semibold text-amber-800"}>
                    {dueIn < 0
                      ? `overdue by ${Math.abs(dueIn)}d — was due ${fmtDateTime(p.due_at)}`
                      : dueIn === 0
                        ? `due today — ${fmtDateTime(p.due_at)}`
                        : `due in ${dueIn}d — ${fmtDateTime(p.due_at)}`}
                  </span>
                )}
                {questionsPassed && (
                  <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
                    Questions deadline passed ({fmtDateTime(p.questions_deadline)})
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={`mb-6 grid grid-cols-2 gap-4 ${canSeeValues ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
        <Stat label="Open proposals" value={stats.open} />
        {canSeeValues && <Stat label="Pipeline value" value={money(stats.pipeline)} accent />}
        <Stat label="Won" value={stats.won} />
        <Stat label="Lost" value={stats.lost} />
        <Stat label="Win rate" value={stats.winRate} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div>
          <div className="mb-4 flex flex-wrap gap-2">
            <label htmlFor="proposals-search" className="sr-only">
              Search proposals by title, solicitation number, agency, NAICS or uploaded file name
            </label>
            <input
              id="proposals-search" type="search" className={`${input} max-w-xs`}
              placeholder="Search title, solicitation #, agency, NAICS, file name…"
              value={search} onChange={(e) => setSearch(e.target.value)}
            />
            <label htmlFor="proposals-status-filter" className="sr-only">
              Filter proposals by status
            </label>
            <select
              id="proposals-status-filter" className={`${input} w-auto`}
              value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s} className="capitalize">{label(s)}</option>
              ))}
            </select>
          </div>

          <div
            tabIndex={0} role="region" aria-label="Scrollable proposals table"
            className={`${card} overflow-x-auto p-0`}
          >
            {filtered.length === 0 ? (
              <Empty
                text={
                  proposals.length === 0
                    ? "No proposals yet. Add the first solicitation with the form."
                    : "No proposals match this search / filter."
                }
              />
            ) : (
              <table className="w-full text-left text-sm">
                <caption className="sr-only">
                  Proposals sorted by due date, soonest first
                </caption>
                <thead>
                  <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-4 py-3">Proposal</th>
                    <th scope="col" className="px-4 py-3">Due</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    {canSeeValues && <th scope="col" className="px-4 py-3">Est. value</th>}
                    <th scope="col" className="px-4 py-3">Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((p) => {
                    const dueIn = daysUntil(p.due_at, now);
                    const actionable = ACTIONABLE.includes(p.status);
                    const questionsPassed =
                      actionable &&
                      !!p.questions_deadline &&
                      new Date(p.questions_deadline).getTime() < now;
                    const dueClass =
                      actionable && dueIn !== null && dueIn <= 3
                        ? "font-bold text-red-700"
                        : actionable && dueIn !== null && dueIn <= 7
                          ? "font-semibold text-amber-700"
                          : "text-slate-700";
                    return (
                      <tr
                        key={p.id}
                        onClick={() => startEdit(p)}
                        className={`cursor-pointer border-b hover:bg-emerald-50/50 ${editing?.id === p.id ? "bg-emerald-50" : ""}`}
                      >
                        <td className="px-4 py-3">
                          <button type="button" onClick={(e) => { e.stopPropagation(); startEdit(p); }}
                            aria-label={`Open proposal ${p.title}`}
                            aria-current={editing?.id === p.id ? "true" : undefined}
                            className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline">{p.title}</button>
                          <span className="block text-xs text-slate-500">
                            {[p.agency, p.solicitation_number, p.naics ? `NAICS ${p.naics}` : null]
                              .filter(Boolean).join(" · ") || "—"}
                          </span>
                          {isAdmin && (filesByProposal.get(p.id)?.length ?? 0) > 0 && (
                            <span className="mt-1 block text-xs text-slate-600">
                              {(filesByProposal.get(p.id) ?? []).length} file(s):{" "}
                              {(filesByProposal.get(p.id) ?? [])
                                .map((f) => f.file_name)
                                .join(", ")}
                            </span>
                          )}
                          {p.source_url && /^https?:\/\//i.test(p.source_url) && (
                            <a
                              href={p.source_url} target="_blank" rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-xs font-medium text-emerald-700 hover:underline"
                            >
                              Source posting ↗
                            </a>
                          )}
                          {questionsPassed && (
                            <span className="mt-1 block w-fit rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
                              Questions deadline passed
                            </span>
                          )}
                        </td>
                        <td className={`px-4 py-3 ${dueClass}`}>
                          {fmtDateTime(p.due_at)}
                          {actionable && dueIn !== null && (
                            <span className="block text-xs">
                              {dueIn < 0
                                ? `overdue ${Math.abs(dueIn)}d`
                                : dueIn === 0
                                  ? "due today"
                                  : `in ${dueIn}d`}
                            </span>
                          )}
                          {p.questions_deadline && (
                            <span className="block text-xs font-normal text-slate-500">
                              Questions by {fmtDateTime(p.questions_deadline)}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge text={p.status} />
                          {canSeeValues && p.status === "won" && (
                            conversionFor(p)
                              ? <span className="mt-1 block text-xs font-semibold text-emerald-700">
                                  Contract linked{conversionFor(p)?.contract?.contract_number
                                    ? ` · ${conversionFor(p)?.contract?.contract_number}` : ""}
                                </span>
                              : <span className="mt-1 block text-xs font-semibold text-amber-700">
                                  Needs Award &amp; Kickoff
                                </span>
                          )}
                          {canSeeValues && p.status === "lost" && debriefFor(p) && (
                            <span className="mt-1 block text-xs font-semibold text-slate-600">
                              Debrief recorded
                            </span>
                          )}
                        </td>
                        {canSeeValues && (
                          <td className="px-4 py-3">
                            {money(p.estimated_value)}
                            {p.awarded_value != null && (
                              <span className="block text-xs text-emerald-700">
                                Awarded {money(p.awarded_value)}
                              </span>
                            )}
                          </td>
                        )}
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {ownerName(p.owner_id)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {canSeeValues
              ? "Select a proposal to open it — edit, send to client, files and delete are inside the opened record. Pipeline value counts draft, in-review and submitted proposals. "
              : isEmployee
                ? "Showing proposals assigned to you. "
                : ""}
            Deadline alerts cover draft / in-review proposals due within 7 days.
            {profile && !isAdmin
              ? " Proposal files and deletion are admin-only."
              : ""}
          </p>
        </div>

        <form className={card} onSubmit={save}>
          <h2 className="font-bold text-[#0a1f44]">
            {editing ? `Edit proposal` : "Add proposal"}
          </h2>
          {editing && (
            <p className="mt-1 truncate text-sm text-slate-500">{editing.title}</p>
          )}
          <Field label="Title" required>
            <input
              required className={input} value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g. Janitorial services — federal building"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Solicitation #">
              <input
                className={input} value={form.solicitation_number}
                onChange={(e) => setForm({ ...form, solicitation_number: e.target.value })}
              />
            </Field>
            <Field label="NAICS">
              <input
                className={input} inputMode="numeric" value={form.naics}
                onChange={(e) => setForm({ ...form, naics: e.target.value })}
                placeholder="561720"
              />
            </Field>
          </div>
          <Field label="Agency / buyer">
            <input
              className={input} value={form.agency}
              onChange={(e) => setForm({ ...form, agency: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Proposal due">
              <input
                type="datetime-local" className={input} value={form.due_at}
                onChange={(e) => setForm({ ...form, due_at: e.target.value })}
              />
            </Field>
            <Field label="Questions deadline">
              <input
                type="datetime-local" className={input} value={form.questions_deadline}
                onChange={(e) => setForm({ ...form, questions_deadline: e.target.value })}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Status" hint={editingConversion
              ? "Converted to a contract — status locked."
              : !canSeeValues
                ? "Won/lost are set by admin or the assigned manager."
                : undefined}>
              <select
                className={`${input} capitalize`} value={form.status}
                disabled={Boolean(editingConversion)}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
              >
                {STATUSES
                  // Employee/member + employee-view: no won/lost action.
                  // The current value stays listed so an already-decided
                  // proposal still displays its status.
                  .filter((s) => canSeeValues || s === form.status ||
                    (s !== "won" && s !== "lost"))
                  .map((s) => (
                    <option key={s} value={s}>{label(s)}</option>
                  ))}
              </select>
            </Field>
            {isAdmin ? (
              <Field label="Owner">
                <select
                  className={input} value={form.owner_id}
                  onChange={(e) => setForm({ ...form, owner_id: e.target.value })}
                >
                  <option value="">
                    Me ({profile?.displayName ?? "Me"})
                  </option>
                  {owners
                    .filter((o) => o.id !== profile?.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {displayName(o, "Team member")}
                      </option>
                    ))}
                  {form.owner_id &&
                    form.owner_id !== profile?.id &&
                    !owners.some((o) => o.id === form.owner_id) && (
                      <option value={form.owner_id}>
                        {ownerName(form.owner_id)}
                      </option>
                    )}
                </select>
              </Field>
            ) : (
              <Field label="Owner">
                <p className="px-1 py-2 text-sm font-semibold text-[#0a1f44]">
                  {editing ? ownerName(editing.owner_id) : `${profile?.displayName ?? "You"} (you)`}
                </p>
              </Field>
            )}
          </div>
          {canSeeValues && formOutcome === "won" && (
            <p role="status" className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              <strong>Award &amp; Kickoff next.</strong> Saving keeps the
              current status and opens the full-width kickoff form below —
              the proposal is marked won and the contract / CRM / quote are
              created only when kickoff succeeds.
            </p>
          )}
          {canSeeValues && formOutcome === "lost" && (
            <p role="status" className="mt-4 rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-800">
              <strong>Loss debrief next.</strong> Saving keeps the current
              status and opens the debrief form below — the proposal is
              marked lost only when the debrief is saved.
            </p>
          )}
          {canSeeValues && editing?.status === "won" && !editingConversion && (
            <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <strong>Won, but no contract yet.</strong> Complete Award
              &amp; Kickoff to create the linked contract, CRM contact
              and quote.
              {canMarkOutcome(editing) && (
                <button type="button" onClick={() => openKickoff(editing)}
                  className={`${btnGreen} mt-2 block min-h-11`}>
                  Complete Award &amp; Kickoff
                </button>
              )}
            </div>
          )}
          {canSeeValues && editing?.status === "lost" && !editingDebrief && (
            <div className="mt-4 rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-800">
              <strong>Lost — no debrief on file in this view.</strong>{" "}
              Record the reason, winner and lessons learned.
              {canMarkOutcome(editing) && (
                <button type="button" onClick={() => openDebrief(editing)}
                  className={`${btnPrimary} mt-2 block min-h-11`}>
                  Add debrief
                </button>
              )}
            </div>
          )}
          {canSeeValues && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Est. value ($)">
              <input
                type="number" min="0" step="0.01" className={input}
                value={form.estimated_value}
                onChange={(e) => setForm({ ...form, estimated_value: e.target.value })}
              />
            </Field>
            <Field label="Awarded value ($)">
              <input
                type="number" min="0" step="0.01" className={input}
                value={form.awarded_value}
                onChange={(e) => setForm({ ...form, awarded_value: e.target.value })}
              />
            </Field>
          </div>
          )}
          <Field label="Source URL">
            <input
              type="url" className={input} value={form.source_url}
              onChange={(e) => setForm({ ...form, source_url: e.target.value })}
              placeholder="https://sam.gov/…"
            />
          </Field>
          {isAdmin && (
          <div className="mt-4 rounded border border-emerald-200 bg-emerald-50/60 p-3">
            <label
              htmlFor="proposal-form-file-upload"
              className="mb-1 block text-xs font-semibold uppercase tracking-wide text-emerald-900"
            >
              Submitted proposal files — upload Word / Excel / PDF
            </label>
            <input
              id="proposal-form-file-upload"
              type="file"
              multiple
              accept=".doc,.docx,.xls,.xlsx,.pdf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={uploading}
              className={`${input} min-h-11`}
              onChange={(e) => {
                if (editing) {
                  uploadFiles(editing, e.target.files);
                } else if (e.target.files?.length) {
                  setStagedFiles(Array.from(e.target.files));
                  setNotice(
                    `${e.target.files.length} file(s) ready — they upload when you save this proposal.`);
                }
                e.target.value = "";
              }}
            />
            <p className="mt-1 text-xs text-slate-600">
              {editing
                ? "Uploads immediately. Same file name replaces the old one — no duplicates. Use Files in this opened record to view/download."
                : stagedFiles.length
                  ? `Ready to upload on save: ${stagedFiles.map((f) => f.name).join(", ")}`
                  : "Pick files now; they upload automatically when you save. Multiple allowed, 25 MB each."}
            </p>
            {editing && (filesByProposal.get(editing.id)?.length ?? 0) > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {(filesByProposal.get(editing.id) ?? []).map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 break-all font-medium text-[#0a1f44]">
                      {f.file_name}
                    </span>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, false)}>View</button>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, true)}>Download</button>
                  </li>
                ))}
              </ul>
            )}
            {uploading && <p role="status" className="mt-2 text-sm">Uploading…</p>}
          </div>
          )}
          <Field label="Notes">
            <textarea
              className={input} rows={4} value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Set-aside, site visit, partner, gating requirements…"
            />
          </Field>
          <button className={`${btnGreen} mt-5 min-h-11 w-full`} type="submit" disabled={saving}>
            {saving ? "Saving…"
              : formOutcome === "won" ? "Save & open Award & Kickoff"
              : formOutcome === "lost" ? "Save & open loss debrief"
              : editing ? "Save changes" : "Add proposal"}
          </button>
          {editing && (
            <button
              type="button" className={`${btnGhost} mt-2 w-full`} onClick={resetForm}
            >
              Cancel editing
            </button>
          )}
          {editing && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-200 pt-4" aria-label="Proposal actions">
              {canMarkOutcome(editing) && !editingConversion &&
                editing.status !== "won" && editing.status !== "lost" && (
                <>
                  <button type="button" className={`${btnGreen} min-h-11`}
                    onClick={() => openKickoff(editing)}>
                    Mark won — Award &amp; Kickoff
                  </button>
                  <button type="button" className={`${btnPrimary} min-h-11`}
                    onClick={() => openDebrief(editing)}>
                    Mark lost — Debrief
                  </button>
                </>
              )}
              {canMarkOutcome(editing) && editing.status === "lost" && (
                <button type="button" className={`${btnPrimary} min-h-11`}
                  onClick={() => openDebrief(editing)}>
                  {editingDebrief ? "Update debrief" : "Add debrief"}
                </button>
              )}
              {editingConversion?.contractId && canSeeValues && (
                <Link href={`/contracts/${editingConversion.contractId}`}
                  className={`${btnGreen} inline-flex min-h-11 items-center`}>
                  Open contract
                </Link>
              )}
              {canSeeValues && (
                <Link
                  href={`/bid-opportunities/new?source_type=proposal&source_id=${editing.id}`}
                  className={`${btnGhost} inline-flex min-h-11 items-center`}
                >
                  Publish to contractors
                </Link>
              )}
              {canSeeValues && (
                <button
                  type="button"
                  className={`${btnGhost} min-h-11`}
                  disabled={sendingToClientId === editing.id}
                  onClick={() => sendToClient(editing)}
                  aria-label={`Send proposal ${editing.title} to client`}
                >
                  {sendingToClientId === editing.id ? "Sending…" : "Send to client"}
                </button>
              )}
              {isAdmin && (
                <button
                  type="button" className={`${btnGhost} min-h-11`}
                  aria-expanded={selectedId === editing.id}
                  onClick={() => openFilesPanel(editing)}
                >
                  Files ({(filesByProposal.get(editing.id) ?? []).length})
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  className="min-h-11 rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                  onClick={() => remove(editing)}
                  aria-label={`Delete proposal ${editing.title}`}
                >
                  Delete proposal
                </button>
              )}
            </div>
          )}
        </form>
      </div>

      {/* Linked records after a win (also discovered for already-won). */}
      {editing && canSeeValues && editingConversion &&
        kickoffForId !== editing.id && (
        <section aria-label={`Linked records for ${editing.title}`}
          className="mt-6 w-full overflow-hidden rounded-xl border border-emerald-300 bg-white shadow-sm">
          <div className="bg-[#0a1f44] px-5 py-4 text-white sm:px-6">
            <h2 className="text-lg font-bold">
              Won — contract, CRM &amp; quote linked
            </h2>
            <p className="mt-1 text-sm text-slate-300">
              {editing.title}
              {editing.agency ? ` · ${editing.agency}` : ""}
              {editing.awarded_value != null
                ? ` · Awarded ${money(editing.awarded_value)}` : ""}
              {" "}· This proposal is already converted; kickoff cannot run again.
            </p>
          </div>
          <div className="grid gap-4 p-5 sm:p-6 lg:grid-cols-3">
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-emerald-700">Contract</p>
              <p className="mt-2 font-semibold text-[#0a1f44]">
                {editingConversion.contract?.contract_number ??
                  editingConversion.contract?.title ??
                  `Contract ${shortId(editingConversion.contractId)}`}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Status: <Badge text={editingConversion.contract?.status ?? "linked"} />
                {editingConversion.contract?.final_amount != null &&
                  <> · {money(editingConversion.contract.final_amount)}</>}
              </p>
              {editingConversion.contractId && (
                <Link href={`/contracts/${editingConversion.contractId}`}
                  className={`${btnGreen} mt-3 inline-flex min-h-11 items-center`}>
                  Open contract
                </Link>
              )}
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-emerald-700">CRM contact</p>
              <p className="mt-2 font-semibold text-[#0a1f44]">
                {editingConversion.crm?.name ??
                  (editingConversion.crmContactId
                    ? `Contact ${shortId(editingConversion.crmContactId)}`
                    : "Not linked yet")}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                {editingConversion.crm
                  ? <>{editingConversion.crm.company ?? "—"} · <Badge text={editingConversion.crm.status ?? "linked"} /></>
                  : editingConversion.crmContactId
                    ? "Linked — details not visible to your role."
                    : "No CRM contact was returned for this conversion."}
              </p>
              {editingConversion.crmContactId && (
                <Link href="/crm" className={`${btnGhost} mt-3 inline-flex min-h-11 items-center`}>
                  Open CRM
                </Link>
              )}
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-emerald-700">Quote</p>
              <p className="mt-2 font-semibold text-[#0a1f44]">
                {editingConversion.quote?.quote_number ??
                  (editingConversion.quoteId
                    ? `Quote ${shortId(editingConversion.quoteId)}`
                    : "Not linked yet")}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                {editingConversion.quote
                  ? <>Status: <Badge text={editingConversion.quote.status ?? "linked"} />
                      {editingConversion.quote.amount != null &&
                        <> · {money(editingConversion.quote.amount)}</>}</>
                  : editingConversion.quoteId
                    ? "Linked — open it from the contract."
                    : "No quote was returned for this conversion."}
              </p>
              {(editingConversion.quoteId || editingConversion.contractId) && (
                <Link href={editingConversion.contractId
                    ? `/contracts/${editingConversion.contractId}` : "/quotes"}
                  className={`${btnGhost} mt-3 inline-flex min-h-11 items-center`}>
                  View quote on contract
                </Link>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Award & Kickoff — full-width win form. */}
      {kickoffProposal && canSeeValues && !conversionFor(kickoffProposal) && (
        <form id="award-kickoff-panel" onSubmit={submitWin} noValidate
          aria-label={`Award and kickoff for ${kickoffProposal.title}`}
          className="mt-6 w-full scroll-mt-24 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
          <div className="bg-[#0a1f44] px-5 py-5 text-white sm:px-6">
            <p className="text-xs font-bold uppercase tracking-widest text-emerald-300">
              {kickoffProposal.status === "won"
                ? "Already won — finish conversion" : "Mark won"}
            </p>
            <h2 className="mt-1 text-xl font-bold sm:text-2xl">Award &amp; Kickoff</h2>
            <p className="mt-1 max-w-3xl text-sm text-slate-300">
              {kickoffProposal.title}
              {kickoffProposal.agency ? ` · ${kickoffProposal.agency}` : ""}
              {kickoffProposal.solicitation_number
                ? ` · Solicitation ${kickoffProposal.solicitation_number}` : ""}
              . Submitting marks the proposal won and creates/links the
              contract, CRM contact and quote in one step.
            </p>
          </div>
          <div className="space-y-8 p-5 sm:p-6">
            {kickoffError && (
              <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
                {kickoffError}
              </p>
            )}

            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                1 · Award
              </legend>
              <div className="mt-2 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <Field label="Award / contract #" required error={kickoffFieldErrors.award_number}>
                  <input id="kickoff-award-number" className={`${input} min-h-11`}
                    value={kickoff.award_number}
                    onChange={(e) => setKickoff({ ...kickoff, award_number: e.target.value })}
                    placeholder="e.g. 47QTCA26D0001" />
                </Field>
                <Field label="Award date" required error={kickoffFieldErrors.award_date}>
                  <input type="date" className={`${input} min-h-11`} value={kickoff.award_date}
                    onChange={(e) => setKickoff({ ...kickoff, award_date: e.target.value })} />
                </Field>
                <Field label="Award amount — total ($)" required error={kickoffFieldErrors.award_amount}
                  hint="Total awarded value incl. options, if known.">
                  <input type="number" min="0" step="0.01" inputMode="decimal"
                    className={`${input} min-h-11`} value={kickoff.award_amount}
                    onChange={(e) => setKickoff({ ...kickoff, award_amount: e.target.value })} />
                </Field>
                <Field label="Agency / client organization">
                  <input className={`${input} min-h-11`} value={kickoff.agency}
                    onChange={(e) => setKickoff({ ...kickoff, agency: e.target.value })} />
                </Field>
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                2 · Base, options &amp; period
              </legend>
              <div className="mt-2 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                <Field label="Base period amount ($)" error={kickoffFieldErrors.base_amount}>
                  <input type="number" min="0" step="0.01" inputMode="decimal"
                    className={`${input} min-h-11`} value={kickoff.base_amount}
                    onChange={(e) => setKickoff({ ...kickoff, base_amount: e.target.value })} />
                </Field>
                <Field label="Option years" error={kickoffFieldErrors.option_years}
                  hint="0 if no options.">
                  <input type="number" min="0" step="1" inputMode="numeric"
                    className={`${input} min-h-11`} value={kickoff.option_years}
                    onChange={(e) => setKickoff({ ...kickoff, option_years: e.target.value })} />
                </Field>
                <Field label="Options amount — total ($)" error={kickoffFieldErrors.options_amount}>
                  <input type="number" min="0" step="0.01" inputMode="decimal"
                    className={`${input} min-h-11`} value={kickoff.options_amount}
                    onChange={(e) => setKickoff({ ...kickoff, options_amount: e.target.value })} />
                </Field>
                <Field label="Period start" required error={kickoffFieldErrors.period_start}>
                  <input type="date" className={`${input} min-h-11`} value={kickoff.period_start}
                    onChange={(e) => setKickoff({ ...kickoff, period_start: e.target.value })} />
                </Field>
                <Field label="Period end" required error={kickoffFieldErrors.period_end}
                  hint="End of base period (or full term if no split).">
                  <input type="date" className={`${input} min-h-11`} value={kickoff.period_end}
                    onChange={(e) => setKickoff({ ...kickoff, period_end: e.target.value })} />
                </Field>
              </div>
              {(() => {
                const base = numOrNull(kickoff.base_amount);
                const opts = numOrNull(kickoff.options_amount);
                const total = numOrNull(kickoff.award_amount);
                if (base == null || opts == null || total == null) return null;
                const sum = base + opts;
                return (
                  <p role="status" className={`mt-3 text-sm ${Math.abs(sum - total) < 0.01
                    ? "text-emerald-800" : "font-medium text-amber-800"}`}>
                    Base + options = {money(sum)}
                    {Math.abs(sum - total) < 0.01
                      ? " — matches the award amount."
                      : ` — differs from the award amount (${money(total)}). You can still submit; check for a ceiling vs. funded amount.`}
                  </p>
                );
              })()}
            </fieldset>

            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                3 · Agency / client contact &amp; place of performance
              </legend>
              <div className="mt-2 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <Field label="Contact name" required error={kickoffFieldErrors.contact_name}
                  hint="Contracting officer / COR / client contact.">
                  <input className={`${input} min-h-11`} value={kickoff.contact_name}
                    onChange={(e) => setKickoff({ ...kickoff, contact_name: e.target.value })} />
                </Field>
                <Field label="Contact email" required error={kickoffFieldErrors.contact_email}
                  hint="Becomes the CRM / client contact.">
                  <input type="email" className={`${input} min-h-11`} value={kickoff.contact_email}
                    onChange={(e) => setKickoff({ ...kickoff, contact_email: e.target.value })} />
                </Field>
                <Field label="Contact phone">
                  <input type="tel" className={`${input} min-h-11`} value={kickoff.contact_phone}
                    onChange={(e) => setKickoff({ ...kickoff, contact_phone: e.target.value })} />
                </Field>
                <Field label="Location / place of performance">
                  <input className={`${input} min-h-11`} value={kickoff.location}
                    onChange={(e) => setKickoff({ ...kickoff, location: e.target.value })}
                    placeholder="City, state / facility" />
                </Field>
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                4 · Delivery, assignment &amp; billing
              </legend>
              <div className="mt-3 grid gap-3 md:grid-cols-3" role="radiogroup"
                aria-label="Delivery model">
                {DELIVERY_MODELS.map((m) => (
                  <label key={m.value}
                    className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 text-sm font-semibold ${kickoff.delivery_model === m.value
                      ? "border-emerald-600 bg-emerald-50 text-[#0a1f44]"
                      : "border-slate-300 bg-white text-slate-700"}`}>
                    <input type="radio" name="delivery-model" value={m.value}
                      checked={kickoff.delivery_model === m.value}
                      onChange={() => setKickoff({ ...kickoff, delivery_model: m.value })}
                      className="h-4 w-4 accent-emerald-700" />
                    {m.label}
                  </label>
                ))}
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <Field
                  label={kickoff.delivery_model === "self_performed"
                    ? "Contractor (optional)" : "Contractor / subcontractor"}
                  required={kickoff.delivery_model !== "self_performed" && contractors.length > 0}
                  error={kickoffFieldErrors.contractor_id}
                  hint={contractorsNote || (kickoff.delivery_model === "self_performed"
                    ? "Optional backup — our employees deliver this contract."
                    : undefined)}>
                  <select className={`${input} min-h-11`} value={kickoff.contractor_id}
                    onChange={(e) => setKickoff({ ...kickoff, contractor_id: e.target.value })}>
                    <option value="">
                      {kickoff.delivery_model === "self_performed"
                        ? "None — self-performed" : "Select contractor…"}
                    </option>
                    {contractors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {[c.company_name, c.contact_name].filter(Boolean).join(" — ") || "Contractor"}
                        {c.status ? ` (${c.status})` : ""}
                      </option>
                    ))}
                  </select>
                </Field>
                {isAdmin ? (
                  <Field label="Manager / contract owner"
                    hint="Becomes the contract owner (saved as proposal owner first).">
                    <select className={`${input} min-h-11`} value={kickoff.manager_id}
                      onChange={(e) => setKickoff({ ...kickoff, manager_id: e.target.value })}>
                      <option value="">Me ({profile?.displayName ?? "Me"})</option>
                      {managerOptions.filter((o) => o.id !== profile?.id).map((o) => (
                        <option key={o.id} value={o.id}>
                          {displayName(o, "Team member")}{o.role ? ` (${o.role})` : ""}
                        </option>
                      ))}
                      {kickoff.manager_id && kickoff.manager_id !== profile?.id &&
                        !managerOptions.some((o) => o.id === kickoff.manager_id) && (
                        <option value={kickoff.manager_id}>{ownerName(kickoff.manager_id)}</option>
                      )}
                    </select>
                  </Field>
                ) : (
                  <Field label="Manager / contract owner">
                    <p className="px-1 py-2 text-sm font-semibold text-[#0a1f44]">
                      {profile?.displayName ?? "You"} (you)
                    </p>
                  </Field>
                )}
                <Field label="Payment terms">
                  <select className={`${input} min-h-11`} value={kickoff.payment_terms}
                    onChange={(e) => setKickoff({ ...kickoff, payment_terms: e.target.value })}>
                    {PAYMENT_TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </Field>
                <Field label="Invoicing cadence">
                  <select className={`${input} min-h-11`} value={kickoff.invoicing_cadence}
                    onChange={(e) => setKickoff({ ...kickoff, invoicing_cadence: e.target.value })}>
                    {INVOICING_CADENCES.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </Field>
              </div>
              {kickoff.delivery_model !== "subcontracted" && (
                <div className="mt-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Employee crew {kickoff.delivery_model === "mixed" ? "(our part)" : ""}
                    {" "}— optional, can assign on the contract
                  </p>
                  {crew.length ? (
                    <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {crew.map((person) => {
                        const checked = kickoff.crew_employee_ids.includes(person.id);
                        return (
                          <label key={person.id}
                            className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${checked
                              ? "border-emerald-600 bg-emerald-50 font-semibold text-[#0a1f44]"
                              : "border-slate-300 bg-white text-slate-700"}`}>
                            <input type="checkbox" checked={checked}
                              className="h-4 w-4 accent-emerald-700"
                              onChange={() => setKickoff({
                                ...kickoff,
                                crew_employee_ids: checked
                                  ? kickoff.crew_employee_ids.filter((id) => id !== person.id)
                                  : [...kickoff.crew_employee_ids, person.id],
                              })} />
                            <span className="min-w-0">
                              <span className="block truncate">{person.full_name ?? "Employee"}</span>
                              {person.job_title &&
                                <span className="block truncate text-xs text-slate-500">{person.job_title}</span>}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-slate-600">{crewNote}</p>
                  )}
                  {crew.length > 0 && kickoff.crew_employee_ids.length > 0 && (
                    <p role="status" className="mt-2 text-sm text-emerald-800">
                      {kickoff.crew_employee_ids.length} crew member(s) selected.
                    </p>
                  )}
                </div>
              )}
            </fieldset>

            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                5 · Compliance &amp; reporting
              </legend>
              <Field label="Compliance / reporting notes"
                hint="CDRLs, QA/QASP, security, badging, invoicing portal (e.g. WAWF/IPP), kickoff meeting, deliverable dates…">
                <textarea className={input} rows={4} value={kickoff.compliance_notes}
                  onChange={(e) => setKickoff({ ...kickoff, compliance_notes: e.target.value })} />
              </Field>
            </fieldset>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
            <button type="submit" disabled={submittingWin}
              className={`${btnGreen} min-h-11 px-6`}>
              {submittingWin ? "Creating contract…"
                : kickoffProposal.status === "won"
                  ? "Complete kickoff — create contract"
                  : "Mark won & create contract"}
            </button>
            <button type="button" disabled={submittingWin} className={`${btnGhost} min-h-11`}
              onClick={() => { setKickoffForId(null); setKickoffError(""); }}>
              Cancel — keep current status
            </button>
            <p className="text-xs text-slate-500">
              If this proposal was already converted, the existing contract
              is shown instead — no duplicate is created.
            </p>
          </div>
        </form>
      )}

      {/* Loss debrief — full-width form (marking lost / already lost). */}
      {debriefProposal && canSeeValues && !conversionFor(debriefProposal) && (
        <form id="loss-debrief-panel" onSubmit={submitLose} noValidate
          aria-label={`Loss debrief for ${debriefProposal.title}`}
          className="mt-6 w-full scroll-mt-24 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
          <div className="bg-[#0a1f44] px-5 py-5 text-white sm:px-6">
            <p className="text-xs font-bold uppercase tracking-widest text-emerald-300">
              {debriefProposal.status === "lost"
                ? "Already lost — debrief" : "Mark lost"}
            </p>
            <h2 className="mt-1 text-xl font-bold sm:text-2xl">Loss Debrief</h2>
            <p className="mt-1 max-w-3xl text-sm text-slate-300">
              {debriefProposal.title}
              {debriefProposal.agency ? ` · ${debriefProposal.agency}` : ""}
              {debriefProposal.solicitation_number
                ? ` · Solicitation ${debriefProposal.solicitation_number}` : ""}
              . Capture why we lost while it is fresh — this feeds the
              recompete and the next proposal.
            </p>
          </div>
          <div className="space-y-8 p-5 sm:p-6">
            {debriefError && (
              <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
                {debriefError}
              </p>
            )}
            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                1 · Outcome
              </legend>
              <div className="mt-2 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <Field label="Main reason we lost" required error={debriefFieldErrors.reason}>
                  <select id="debrief-reason" className={`${input} min-h-11`} value={debrief.reason}
                    onChange={(e) => setDebrief({ ...debrief, reason: e.target.value })}>
                    <option value="">Select reason…</option>
                    {LOSS_REASONS.map((r) => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                    {debrief.reason &&
                      !LOSS_REASONS.some((r) => r.value === debrief.reason) && (
                      <option value={debrief.reason}>{label(debrief.reason)}</option>
                    )}
                  </select>
                </Field>
                <Field label="Competitor / winner">
                  <input className={`${input} min-h-11`} value={debrief.competitor_name}
                    onChange={(e) => setDebrief({ ...debrief, competitor_name: e.target.value })}
                    placeholder="Winning company, if known" />
                </Field>
                <Field label="Winning price ($)" error={debriefFieldErrors.winning_price}>
                  <input type="number" min="0" step="0.01" inputMode="decimal"
                    className={`${input} min-h-11`} value={debrief.winning_price}
                    onChange={(e) => setDebrief({ ...debrief, winning_price: e.target.value })} />
                </Field>
                <Field label="Our submitted price ($)" error={debriefFieldErrors.submitted_price}>
                  <input type="number" min="0" step="0.01" inputMode="decimal"
                    className={`${input} min-h-11`} value={debrief.submitted_price}
                    onChange={(e) => setDebrief({ ...debrief, submitted_price: e.target.value })} />
                </Field>
              </div>
              {(() => {
                const win = numOrNull(debrief.winning_price);
                const ours = numOrNull(debrief.submitted_price);
                if (win == null || ours == null || win <= 0) return null;
                const diff = ours - win;
                return (
                  <p role="status" className="mt-3 text-sm text-slate-700">
                    {diff > 0
                      ? <>We were <strong>{money(diff)}</strong> ({((diff / win) * 100).toFixed(1)}%) above the winning price.</>
                      : diff < 0
                        ? <>We were <strong>{money(-diff)}</strong> below the winning price — loss was not on price alone.</>
                        : "Same price as the winner."}
                  </p>
                );
              })()}
              <Field label="Reason detail"
                hint="What the agency actually said — strengths/weaknesses, evaluation notes.">
                <textarea className={input} rows={3} value={debrief.reason_detail}
                  onChange={(e) => setDebrief({ ...debrief, reason_detail: e.target.value })} />
              </Field>
            </fieldset>
            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                2 · Debrief &amp; lessons
              </legend>
              <div className="mt-2 grid gap-4 md:grid-cols-2">
                <Field label="Debrief requested">
                  <input type="date" className={`${input} min-h-11`}
                    value={debrief.debrief_requested_at}
                    onChange={(e) => setDebrief({ ...debrief, debrief_requested_at: e.target.value })} />
                </Field>
                <Field label="Debrief received" error={debriefFieldErrors.debrief_received_at}>
                  <input type="date" className={`${input} min-h-11`}
                    value={debrief.debrief_received_at}
                    onChange={(e) => setDebrief({ ...debrief, debrief_received_at: e.target.value })} />
                </Field>
              </div>
              <Field label="Lessons learned"
                hint="What we change next time — pricing, teaming, past performance, proposal process.">
                <textarea className={input} rows={4} value={debrief.lessons_learned}
                  onChange={(e) => setDebrief({ ...debrief, lessons_learned: e.target.value })} />
              </Field>
            </fieldset>
            <fieldset>
              <legend className="text-sm font-bold uppercase tracking-wide text-[#0a1f44]">
                3 · Follow-up &amp; recompete
              </legend>
              <div className="mt-2 grid gap-4 md:grid-cols-2">
                <Field label="Follow-up date"
                  hint="Check in with the agency / winner for subcontracting or feedback.">
                  <input type="date" className={`${input} min-h-11`} value={debrief.follow_up_date}
                    onChange={(e) => setDebrief({ ...debrief, follow_up_date: e.target.value })} />
                </Field>
                <Field label="Recompete date"
                  hint="Expected re-solicitation / incumbent contract end.">
                  <input type="date" className={`${input} min-h-11`} value={debrief.recompete_date}
                    onChange={(e) => setDebrief({ ...debrief, recompete_date: e.target.value })} />
                </Field>
              </div>
            </fieldset>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
            <button type="submit" disabled={submittingLose}
              className={`${btnPrimary} min-h-11 px-6`}>
              {submittingLose ? "Saving debrief…"
                : debriefProposal.status === "lost"
                  ? "Save debrief" : "Mark lost & save debrief"}
            </button>
            <button type="button" disabled={submittingLose} className={`${btnGhost} min-h-11`}
              onClick={() => { setDebriefForId(null); setDebriefError(""); }}>
              Cancel — keep current status
            </button>
          </div>
        </form>
      )}

      {/* Debrief summary on a lost proposal. */}
      {editing && canSeeValues && editing.status === "lost" &&
        editingDebrief && debriefForId !== editing.id && (
        <section aria-label={`Debrief summary for ${editing.title}`}
          className="mt-6 w-full overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3 bg-[#0a1f44] px-5 py-4 text-white sm:px-6">
            <div>
              <h2 className="text-lg font-bold">Loss debrief</h2>
              <p className="mt-1 text-sm text-slate-300">
                {editing.title}{editing.agency ? ` · ${editing.agency}` : ""}
              </p>
            </div>
            {canMarkOutcome(editing) && (
              <button type="button" onClick={() => openDebrief(editing)}
                className={`${btnGhost} min-h-11`}>
                Update debrief
              </button>
            )}
          </div>
          <dl className="grid gap-4 p-5 sm:p-6 md:grid-cols-2 xl:grid-cols-4">
            {[
              ["Main reason",
                LOSS_REASONS.find((r) => r.value === editingDebrief.reason)?.label ??
                (editingDebrief.reason ? label(editingDebrief.reason) : "—")],
              ["Competitor / winner", editingDebrief.competitorName ?? "—"],
              ["Winning price", money(editingDebrief.winningPrice)],
              ["Our submitted price", money(editingDebrief.submittedPrice)],
              ["Debrief requested", fmtDay(editingDebrief.debriefRequestedAt)],
              ["Debrief received", fmtDay(editingDebrief.debriefReceivedAt)],
              ["Follow-up date", fmtDay(editingDebrief.followUpDate)],
              ["Recompete date", fmtDay(editingDebrief.recompeteDate)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-slate-200 p-4">
                <dt className="text-xs font-bold uppercase tracking-wide text-emerald-700">{k}</dt>
                <dd className="mt-1 font-semibold text-[#0a1f44]">{v}</dd>
              </div>
            ))}
            {editingDebrief.reasonDetail && (
              <div className="rounded-lg border border-slate-200 p-4 md:col-span-2">
                <dt className="text-xs font-bold uppercase tracking-wide text-emerald-700">Reason detail</dt>
                <dd className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                  {editingDebrief.reasonDetail}
                </dd>
              </div>
            )}
            {editingDebrief.lessonsLearned && (
              <div className="rounded-lg border border-slate-200 p-4 md:col-span-2">
                <dt className="text-xs font-bold uppercase tracking-wide text-emerald-700">Lessons learned</dt>
                <dd className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                  {editingDebrief.lessonsLearned}
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {isAdmin && selectedId && (() => {
        const sel = proposals.find((x) => x.id === selectedId);
        if (!sel) return null;
        const selFiles = filesByProposal.get(sel.id) ?? [];
        return (
          <section
            id="proposal-files-panel"
            aria-label={`Submitted files for ${sel.title}`}
            className={`${card} mt-6 scroll-mt-24`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-bold text-[#0a1f44]">
                  Submitted files — {sel.title}
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  {[sel.agency, sel.solicitation_number].filter(Boolean).join(" · ")}
                  {sel.agency || sel.solicitation_number ? " · " : ""}
                  Word, Excel or PDF, up to 25 MB each. Uploading a file with
                  the same name replaces the old one — no duplicates.
                </p>
              </div>
              <button
                type="button" className={btnGhost}
                onClick={() => setSelectedId(null)}
              >
                Close
              </button>
            </div>

            {filesError && (
              <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {filesError} — if this mentions proposal_files, run migration
                0014 in this Supabase project, then reload.
              </p>
            )}

            <div className="mt-4">
              <label
                htmlFor="proposal-file-upload"
                className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
              >
                Upload submitted proposal files (multiple allowed)
              </label>
              <input
                id="proposal-file-upload"
                type="file"
                multiple
                accept=".doc,.docx,.xls,.xlsx,.pdf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={uploading}
                className={`${input} min-h-11`}
                onChange={(e) => {
                  uploadFiles(sel, e.target.files);
                  e.target.value = "";
                }}
              />
              {uploading && (
                <p role="status" className="mt-2 text-sm text-slate-600">
                  Uploading…
                </p>
              )}
            </div>

            {selFiles.length === 0 ? (
              <Empty text="No files uploaded for this proposal yet." />
            ) : (
              <ul className="mt-4 divide-y">
                {selFiles.map((f) => (
                  <li
                    key={f.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block break-all font-semibold text-[#0a1f44]">
                        {f.file_name}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {fileExt(f.file_name).toUpperCase()} ·{" "}
                        {fmtBytes(f.size_bytes)} · uploaded{" "}
                        {fmtDateTime(f.updated_at ?? f.created_at)}
                      </span>
                    </span>
                    <button
                      type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, false)}
                      aria-label={`View ${f.file_name} in browser`}
                    >
                      View
                    </button>
                    <button
                      type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, true)}
                      aria-label={`Download ${f.file_name}`}
                    >
                      Download
                    </button>
                    <button
                      type="button"
                      className="min-h-11 rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                      onClick={() => deleteFile(f)}
                      aria-label={`Delete ${f.file_name}`}
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-slate-500">
              PDFs preview in the browser; Word/Excel open or download
              depending on the browser. Files are private — admin only,
              opened through a signed link that expires in 60 minutes.
            </p>
          </section>
        );
      })()}
    </div>
  );
}
