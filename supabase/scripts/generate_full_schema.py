#!/usr/bin/env python3
"""Generate supabase/migrations/0001_full_schema.sql from types/database.ts.

The generated TypeScript types are the only surviving description of the
original database, so this script parses every table's Row/Insert types and
Relationships, maps them to Postgres types, and emits an all-in-one fresh-DB
migration (tables + FKs + indexes + helper functions + RLS). Policies are
adapted from supabase/reference/rls_hardening_original.sql.

Re-run after regenerating types/database.ts:
    python3 supabase/scripts/generate_full_schema.py
It prints table/column/FK/index/policy counts. Review the diff before use;
type mapping involves guesses (see GUESSES in the generated header).
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]          # ivibez-rebuild/
TYPES = ROOT / "types" / "database.ts"
OUT = ROOT / "supabase" / "migrations" / "0001_full_schema.sql"

EXPECTED = """admin_users app_admins audit_logs contact_submissions contract_activity
contract_completion_documents contract_completion_submissions contract_deliverables
contract_expense_submissions contract_milestones contract_opportunities
contract_payments contract_updates contract_vendors contracts deals gov_submissions
invitations membership_requests organizations orgs platform_admins profiles
realestate_submissions reports seller_leads service_request_activity
service_request_events service_requests""".split()

# ---------------------------------------------------------------- parsing --
def parse(src):
    starts = [m for m in re.finditer(r"^      (\w+): \{\n        Row:", src, re.M)]
    tables = []
    for i, m in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else src.index("\n    Views:")
        seg = src[m.start():end]
        def block(name):
            b = re.search(name + r": \{(.*?)\n        \}", seg, re.S).group(1)
            return [(c, bool(opt), t.strip())
                    for c, opt, t in re.findall(r"^\s+(\w+)(\?)?: (.+)$", b, re.M)]
        row, ins = block("Row"), block("Insert")
        ins_opt = {c: opt for c, opt, _ in ins}
        rels = []
        for fk, cols, one, ref, refcols in re.findall(
                r'foreignKeyName: "([^"]+)".*?columns: \[([^\]]*)\].*?'
                r'isOneToOne: (\w+).*?referencedRelation: "([^"]+)".*?'
                r'referencedColumns: \[([^\]]*)\]', seg, re.S):
            rels.append(dict(name=fk,
                             cols=re.findall(r'"(\w+)"', cols),
                             one=one == "true", ref=ref,
                             refcols=re.findall(r'"(\w+)"', refcols)))
        tables.append(dict(name=m.group(1),
                           cols=[dict(name=c, ts=t, nullable=t.endswith("| null"),
                                      ins_opt=ins_opt.get(c, False))
                                 for c, _, t in row],
                           rels=rels))
    return tables

# ------------------------------------------------------------- type mapping --
# *_id columns that are NOT uuids: human tracking ids and polymorphic /
# external submission ids.
TEXT_ID = {("contracts", "tracking_id"), ("service_requests", "tracking_id"),
           ("contact_submissions", "submission_id"),
           ("gov_submissions", "submission_id"),
           ("realestate_submissions", "submission_id"),
           ("audit_logs", "entity_id"), ("audit_logs", "record_id")}
UUID_BY = {"uploaded_by", "submitted_by", "created_by", "invited_by",
           "approved_by", "reviewed_by", "paid_by", "generated_by",
           "owner_approved_by", "admin_reviewed_by", "awarded_by", "changed_by"}
TIMESTAMPTZ = {"last_updated", "deadline", "period_start", "period_end",
               "start_date", "end_date"}
INT_COLS = {("contract_completion_submissions", "revision_number"),
            ("reports", "contract_count"), ("seller_leads", "bedrooms")}

def pg_type(table, col):
    base = col["ts"].replace(" | null", "").strip()
    n = col["name"]
    if base == "Json":
        return "jsonb"
    if base == "boolean":
        return "boolean"
    if base == "number":
        return "integer" if (table, n) in INT_COLS else "numeric"
    if base == "string[]":
        return "text[]"
    assert base == "string", (table, n, base)
    if (table, n) in TEXT_ID:
        return "text"
    if n == "id" or n.endswith("_id") or n in UUID_BY:
        return "uuid"
    if n.endswith("_at") or n in TIMESTAMPTZ:
        return "timestamptz"
    return "text"

STATUS_DEFAULT = {
    ("contract_completion_submissions", "status"): "'pending'",
    ("contract_expense_submissions", "status"): "'pending'",
    ("membership_requests", "status"): "'pending'",
    ("gov_submissions", "status"): "'new'",
    ("realestate_submissions", "status"): "'new'",
    ("contracts", "status"): "'draft'",
    ("contracts", "payment_status"): "'pending'",
    ("contract_payments", "payment_status"): "'pending'",
    ("contract_vendors", "assignment_status"): "'assigned'",
    ("orgs", "verification_status"): "'pending'",
    ("service_requests", "status"): "'pending'",
    ("reports", "status"): "'draft'",
    ("invitations", "role"): "'member'",
    ("profiles", "role"): "'viewer'",
}
BOOL_DEFAULT = {"approved_for_payment": "false", "awarded": "false",
                "paid": "false", "completed": "false",
                "deliverables_submitted": "false",
                "allow_self_registration": "false",
                "require_admin_approval": "true"}

def default_for(table, col, typ):
    n = col["name"]
    if n == "id":
        return None if table == "profiles" else "gen_random_uuid()"
    if n in ("created_at", "added_at", "requested_at", "updated_at",
             "last_updated", "submitted_at"):
        return "now()"
    if (table, n) in STATUS_DEFAULT:
        return STATUS_DEFAULT[(table, n)]
    if n in BOOL_DEFAULT:
        return BOOL_DEFAULT[n]
    if typ == "jsonb" and not col["nullable"]:
        return "'{}'::jsonb"
    if (table, n) == ("invitations", "token"):
        return ("replace(gen_random_uuid()::text, '-', '') || "
                "replace(gen_random_uuid()::text, '-', '')")
    if (table, n) == ("contracts", "progress_percentage"):
        return "0"
    if (table, n) == ("reports", "contract_count"):
        return "0"
    return None

ROLES = "('owner','admin','manager','member','client','vendor','auditor','viewer')"
INLINE = {  # extra inline constraints per table (PKs for id-less admin tables,
            # uniques). profiles.id PK is added generically.
    "app_admins": ["constraint app_admins_pkey primary key (user_id)"],
    "platform_admins": ["constraint platform_admins_pkey primary key (user_id)"],
    "invitations": ["constraint invitations_token_key unique (token)",
                    f"constraint invitations_role_check check (role in {ROLES})"],
    "contracts": ["constraint contracts_tracking_id_key unique (tracking_id)",
                  "constraint contracts_progress_check check "
                  "(progress_percentage is null or "
                  "(progress_percentage >= 0 and progress_percentage <= 100))"],
    "contract_payments": ["constraint contract_payments_contract_id_key "
                          "unique (contract_id)"],
    "profiles": [f"constraint profiles_role_check check "
                 f"(role is null or role in {ROLES})"],
}

def table_ddl(t):
    lines = []
    for col in t["cols"]:
        typ = pg_type(t["name"], col)
        parts = [f"  {col['name']} {typ}"]
        d = default_for(t["name"], col, typ)
        if d:
            parts.append(f"default {d}")
        if not col["nullable"]:
            parts.append("not null")
        if col["name"] == "id":
            parts.append(f"constraint {t['name']}_pkey primary key")
        lines.append(" ".join(parts))
    lines += ["  " + c for c in INLINE.get(t["name"], [])]
    return (f"create table if not exists public.{t['name']} (\n"
            + ",\n".join(lines) + "\n);")

# --------------------------------------------------------------------- FKs --
def on_delete(table, col, nullable):
    if col == "org_id":
        return ("cascade" if table in ("invitations", "membership_requests",
                "admin_users", "service_request_events") else "set null")
    if col == "contract_id":
        return "restrict" if table == "contract_payments" else "cascade"
    if col == "request_id":
        return "cascade"
    return "set null" if nullable else "no action"

def fk_ddl(tables):
    by_name = {t["name"]: t for t in tables}
    seen, out = set(), []
    # profiles.id -> auth.users is not in Relationships; added per spec.
    out.append(("profiles", "profiles_id_auth_users_fkey",
                "alter table public.profiles add constraint "
                "profiles_id_auth_users_fkey foreign key (id) "
                "references auth.users (id) on delete cascade"))
    for t in tables:
        colmap = {c["name"]: c for c in t["cols"]}
        for r in t["rels"]:
            key = (t["name"], tuple(r["cols"]), r["ref"])
            if key in seen:      # generated types repeat some org FKs
                continue
            seen.add(key)
            name = r["name"]
            if name == "profiles_org_id_fkey" and t["name"] != "profiles":
                name = f"{t['name']}_org_id_fkey"
            assert r["ref"] in by_name, r
            nullable = all(colmap[c]["nullable"] for c in r["cols"])
            act = on_delete(t["name"], r["cols"][0], nullable)
            out.append((t["name"], name,
                        f"alter table public.{t['name']} add constraint {name} "
                        f"foreign key ({', '.join(r['cols'])}) references "
                        f"public.{r['ref']} ({', '.join(r['refcols'])}) "
                        f"on delete {act}"))
    lines = ["-- Foreign keys from the Relationships sections of "
             "types/database.ts,",
             "-- de-duplicated (the generated types repeat a profiles_org_id_fkey",
             "-- on several tables; those are renamed <table>_org_id_fkey).",
             "-- Added after all tables exist, so creation order does not matter",
             "-- (organizations <-> profiles is circular). ON DELETE actions are",
             "-- guessed: children cascade, org references set null where the",
             "-- column is nullable, contract_payments.contract_id restricts so",
             "-- payment records survive a contract delete attempt.",
             "-- Columns that look like user references but have NO relationship",
             "-- in the types (created_by, client_id, owner_id, submitted_by, ...)",
             "-- deliberately get no FK, matching the original schema as far as",
             "-- the types show it; they are indexed instead."]
    for _, name, stmt in out:
        lines.append(
            "do $$ begin\n"
            f"  {stmt};\n"
            "exception when duplicate_object then null;\n"
            "end $$;")
    return "\n".join(lines), len(out)

# ----------------------------------------------------------------- indexes --
INDEX_COLS = {"org_id", "user_id", "contract_id", "request_id", "vendor_id",
              "client_id", "submitted_by", "status", "created_at", "email",
              "submission_id", "parent_submission_id", "service_request_id",
              "source_request_id", "actor_id", "owner_id"}
SKIP_INDEX = {("contract_payments", "contract_id"),   # unique constraint
              ("profiles", "email")}                  # unique index below

def index_ddl(tables):
    lines, n = [], 0
    for t in tables:
        for col in t["cols"]:
            cn = col["name"]
            if (cn in INDEX_COLS or cn.endswith("_status")) \
                    and (t["name"], cn) not in SKIP_INDEX:
                lines.append(f"create index if not exists "
                             f"idx_{t['name']}_{cn} on public.{t['name']} ({cn});")
                n += 1
    extra = [
        "-- unique / partial indexes (guessed where noted in the header)",
        "create unique index if not exists uq_profiles_email_lower "
        "on public.profiles (lower(email)) where email is not null;",
        "create unique index if not exists uq_service_requests_tracking_id "
        "on public.service_requests (tracking_id) where tracking_id is not null;",
        "create unique index if not exists uq_admin_users_user_org "
        "on public.admin_users (user_id, org_id) where org_id is not null;",
        "create unique index if not exists uq_admin_users_user_no_org "
        "on public.admin_users (user_id) where org_id is null;",
        "create unique index if not exists uq_contract_vendors_contract_vendor "
        "on public.contract_vendors (contract_id, vendor_id) "
        "where contract_id is not null and vendor_id is not null;",
    ]
    return "\n".join(lines + extra), n + len(extra) - 1

# --------------------------------------------------------------- functions --
FUNCTIONS_SQL = r"""
-- Helper functions. current_org_id / my_org_id / my_role / current_role /
-- is_platform_admin / is_service_role / generate_tracking_id /
-- my_profile_context / report_checksum_sha256 / custom_access_token_hook are
-- the RPCs listed in types/database.ts; current_role_name / is_org_manager
-- come from the reference hardening file. SECURITY DEFINER so policies that
-- call them do not recurse through RLS on profiles / the admin tables.
create or replace function public.current_org_id()
returns uuid language sql stable security definer set search_path = public as $$
  select org_id from public.profiles where id = auth.uid()
$$;

create or replace function public.my_org_id()
returns uuid language sql stable security definer set search_path = public as $$
  select public.current_org_id()
$$;

create or replace function public.current_role_name()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select public.current_role_name()
$$;

create or replace function public.current_role()
returns text language sql stable security definer set search_path = public as $$
  select public.current_role_name()
$$;

-- Three platform-admin tables exist and different routes check different
-- ones; honour all three until they are consolidated into one.
create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    exists (select 1 from public.admin_users     where user_id = auth.uid())
    or exists (select 1 from public.platform_admins where user_id = auth.uid())
    or exists (select 1 from public.app_admins   where user_id = auth.uid())
  )
$$;

create or replace function public.is_org_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role_name() in ('owner','admin','manager'), false)
$$;

-- True when the request carries the service_role JWT claim. Note the
-- service_role Postgres role also has BYPASSRLS in Supabase, so service-role
-- API routes bypass every policy below regardless of this function; their
-- safety depends entirely on validation in the route code.
create or replace function public.is_service_role()
returns boolean language sql stable set search_path = public as $$
  select coalesce(auth.jwt() ->> 'role', '') = 'service_role'
      or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
$$;

create or replace function public.my_profile_context()
returns table (org_id uuid, role text)
language sql stable security definer set search_path = public as $$
  select p.org_id, p.role from public.profiles p where p.id = auth.uid()
$$;

-- Human-readable tracking id, e.g. IVB-20261227-9F3AC21B. Format is a guess;
-- change the prefix argument at call sites, not existing stored values.
create or replace function public.generate_tracking_id(prefix text default 'IVB')
returns text language sql volatile set search_path = public as $$
  select coalesce(nullif(prefix, ''), 'IVB') || '-'
      || to_char(now(), 'YYYYMMDD') || '-'
      || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
$$;

create or replace function public.report_checksum_sha256(payload jsonb)
returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(coalesce(payload, 'null'::jsonb)::text, 'UTF8')), 'hex')
$$;

-- NO-OP placeholder so the RPC exists. Do NOT enable this as the project's
-- custom access token hook until the claims it should add are designed and
-- reviewed; enabling a hook that errors or drops claims can lock out logins.
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb language sql stable set search_path = public as $$
  select event
$$;

revoke all on function public.current_org_id(), public.my_org_id(),
  public.current_role_name(), public.my_role(), public.current_role(),
  public.is_platform_admin(), public.is_org_manager(), public.is_service_role(),
  public.my_profile_context(), public.generate_tracking_id(text),
  public.report_checksum_sha256(jsonb), public.custom_access_token_hook(jsonb)
  from public;
grant execute on function public.current_org_id(), public.my_org_id(),
  public.current_role_name(), public.my_role(), public.current_role(),
  public.is_platform_admin(), public.is_org_manager(), public.is_service_role(),
  public.my_profile_context(), public.generate_tracking_id(text),
  public.report_checksum_sha256(jsonb)
  to authenticated, service_role;
-- Only the auth server may call the access-token hook.
do $$ begin
  grant execute on function public.custom_access_token_hook(jsonb)
    to supabase_auth_admin;
exception when undefined_object then null;  -- non-Supabase Postgres
end $$;

-- Keep updated_at / last_updated honest (columns guessed to be maintained
-- by the app before; a trigger cannot hurt explicit values on insert).
create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function public.set_last_updated()
returns trigger language plpgsql set search_path = public as $$
begin
  new.last_updated := now();
  return new;
end $$;
"""

UPDATED_AT_TABLES = ["profiles", "organizations", "contracts",
                     "service_requests", "contract_completion_submissions"]

def trigger_ddl():
    lines = []
    for t in UPDATED_AT_TABLES:
        lines.append(f"drop trigger if exists trg_{t}_updated_at on public.{t};")
        lines.append(f"create trigger trg_{t}_updated_at before update "
                     f"on public.{t} for each row "
                     f"execute function public.set_updated_at();")
    lines.append("drop trigger if exists trg_contracts_last_updated "
                 "on public.contracts;")
    lines.append("create trigger trg_contracts_last_updated before update "
                 "on public.contracts for each row "
                 "execute function public.set_last_updated();")
    return "\n".join(lines)

PROFILE_GUARD_SQL = r"""
-- RLS alone cannot stop a user promoting their own profile to 'owner' or
-- moving themselves into another org; this trigger can (from the reference
-- hardening file, unchanged).
create or replace function public.prevent_profile_privilege_escalation()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  caller_role text := public.current_role_name();
  caller_org  uuid := public.current_org_id();
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new; -- service role / platform admin
  end if;
  if new.role is distinct from old.role or new.org_id is distinct from old.org_id then
    if caller_role in ('owner','admin','manager') and caller_org = old.org_id
       and (new.role <> 'owner' or caller_role = 'owner') then
      return new;
    end if;
    if auth.uid() = old.id and old.org_id is null
       and coalesce(new.role,'viewer') in ('client','viewer','member','vendor') then
      return new;
    end if;
    raise exception 'profile role/org change not permitted';
  end if;
  return new;
end $$;
drop trigger if exists hardening_profiles_privilege_guard on public.profiles;
create trigger hardening_profiles_privilege_guard
  before update on public.profiles
  for each row execute function public.prevent_profile_privilege_escalation();
"""

# ---------------------------------------------------------------- policies --
PA = "public.is_platform_admin()"
MGR = "public.is_org_manager()"
ORG = "org_id = public.current_org_id()"
UID = "auth.uid()"
def role_in(*roles):
    return "public.current_role_name() in (" + ",".join(f"'{r}'" for r in roles) + ")"
CONTRACT_CHILD = ("exists (select 1 from public.contracts c "
                  "where c.id = contract_id and (c.org_id = public.current_org_id() "
                  f"or c.vendor_id = {UID} or c.client_id = {UID} or {PA}))")
REQUEST_CHILD = ("exists (select 1 from public.service_requests r "
                 "where r.id = request_id and (r.org_id = public.current_org_id() "
                 f"or r.submitted_by = {UID} or {PA}))")
MGR_ORG_CONTRACT = ("exists (select 1 from public.contracts c "
                    "where c.id = contract_id "
                    f"and c.org_id = public.current_org_id() and {MGR})")

def pol(table, cmd, using=None, check=None, roles="authenticated", name=None):
    name = name or f"hardening_{table}_{cmd}"
    sql = [f"drop policy if exists {name} on public.{table};",
           f"create policy {name} on public.{table} for {cmd} to {roles}"]
    if using is not None:
        sql.append(f"  using ({using})")
    if check is not None:
        sql.append(f"  with check ({check})")
    return "\n".join(sql) + ";"

def crud(table, sel, ins, upd, dele):
    """sel/ins/upd/dele: expression or None to omit that policy."""
    out = []
    if sel:  out.append(pol(table, "select", using=sel))
    if ins:  out.append(pol(table, "insert", check=ins))
    if upd:  out.append(pol(table, "update", using=upd, check=upd))
    if dele: out.append(pol(table, "delete", using=dele))
    return out

def policy_ddl():
    p = []
    # profiles: self, same org, platform admin
    p += crud("profiles",
              f"id = {UID} or {ORG} or {PA}",
              f"id = {UID} or {PA}",
              f"id = {UID} or ({ORG} and {MGR}) or {PA}",
              PA)
    # platform-admin tables: read self/platform, write platform only
    for t in ("admin_users", "platform_admins", "app_admins"):
        p += crud(t, f"user_id = {UID} or {PA}", PA, PA, PA)
    # organizations: any signed-in user may list (onboarding/join flow);
    # restrict the select policy if the org directory should be private.
    p += crud("organizations", "true", f"created_by = {UID} or {PA}",
              f"created_by = {UID} or (id = public.current_org_id() and {MGR}) or {PA}",
              PA)
    p += crud("orgs", "true", PA, PA, PA)
    # invitations: org managers only (token is a bearer secret; the
    # preview/accept flow must go through a service-role API route)
    p += crud("invitations", f"({ORG} and {MGR}) or {PA}",
              f"({ORG} and {MGR} and invited_by = {UID}) or {PA}",
              f"({ORG} and {MGR}) or {PA}", f"({ORG} and {MGR}) or {PA}")
    # membership_requests: requester + org managers; anon may file a fresh
    # unapproved request with no user attached (public form), nothing more.
    p += crud("membership_requests",
              f"user_id = {UID} or ({ORG} and {MGR}) or {PA}",
              f"(user_id = {UID} and approved_by is null and approved_at is null "
              f"and coalesce(status, 'pending') = 'pending') or {PA}",
              f"({ORG} and {MGR}) or {PA}",
              f"user_id = {UID} or ({ORG} and {MGR}) or {PA}")
    p.append(pol("membership_requests", "insert", roles="anon",
                 name="public_membership_requests_insert_anon",
                 check="user_id is null and approved_by is null "
                       "and approved_at is null "
                       "and coalesce(status, 'pending') = 'pending'"))
    # audit_logs: append-only for authenticated (even platform admins);
    # read by org managers / platform. Service role bypasses as always.
    p += crud("audit_logs", f"({ORG} and {MGR}) or {PA}",
              f"user_id = {UID} or {PA}", None, None)
    # contracts: org members, the vendor, the client, the owner
    p += crud("contracts",
              f"{ORG} or vendor_id = {UID} or client_id = {UID} "
              f"or owner_id = {UID} or {PA}",
              f"({ORG} and {MGR}) or {PA}",
              f"({ORG} and {role_in('owner','admin','manager','member')}) "
              f"or vendor_id = {UID} or {PA}",
              f"({ORG} and {role_in('owner','admin')}) or {PA}")
    # contract child tables via the parent contract; own-row clauses added
    # for the assigned vendor / submitter / uploader.
    own = {"contract_vendors": f"vendor_id = {UID}",
           "contract_expense_submissions": f"vendor_id = {UID}",
           "contract_completion_submissions": f"submitted_by = {UID}",
           "contract_completion_documents": f"uploaded_by = {UID}",
           "contract_deliverables": f"uploaded_by = {UID}"}
    for t in ("contract_activity", "contract_completion_documents",
              "contract_completion_submissions", "contract_deliverables",
              "contract_expense_submissions", "contract_vendors"):
        expr = CONTRACT_CHILD + (f" or {own[t]}" if t in own else "")
        p += crud(t, expr, expr, expr, f"({expr}) and ({MGR} or {PA})")
    # contract_payments: money. Vendor reads own payments but cannot write
    # them (tightened vs the reference file, which let the vendor update).
    p += crud("contract_payments",
              f"vendor_id = {UID} or {PA} or {MGR_ORG_CONTRACT}",
              f"{PA} or {MGR_ORG_CONTRACT}",
              f"{PA} or {MGR_ORG_CONTRACT}",
              PA)
    # service_requests: org, submitter, client. A client with no org may
    # file a request (org_id null); org requests must be their own org.
    p += crud("service_requests",
              f"{ORG} or submitted_by = {UID} or user_id = {UID} "
              f"or client_id = {UID} or {PA}",
              f"(submitted_by = {UID} and (org_id is null or {ORG})) or {PA}",
              f"({ORG} and {MGR}) or submitted_by = {UID} or {PA}",
              f"({ORG} and {role_in('owner','admin')}) or {PA}")
    for t in ("service_request_activity", "service_request_events",
              "contract_milestones", "contract_updates"):
        p += crud(t, REQUEST_CHILD, REQUEST_CHILD, REQUEST_CHILD,
                  f"({REQUEST_CHILD}) and ({MGR} or {PA})")
    # reports: org owner/admin/manager/auditor, plus the client the report
    # is about and whoever generated it (read-only for those two).
    p += crud("reports",
              f"({ORG} and {role_in('owner','admin','manager','auditor')}) "
              f"or client_id = {UID} or generated_by = {UID} or {PA}",
              f"({ORG} and {role_in('owner','admin','manager','auditor')} "
              f"and generated_by = {UID}) or {PA}",
              f"({ORG} and {role_in('owner','admin','manager')}) or {PA}",
              f"({ORG} and {role_in('owner','admin')}) or {PA}")
    # personal tables
    for t in ("contract_opportunities", "deals"):
        p += crud(t, f"user_id = {UID} or {PA}", f"user_id = {UID} or {PA}",
                  f"user_id = {UID} or {PA}", f"user_id = {UID} or {PA}")
    # public-form submissions / leads: platform-admin only for signed-in
    # users (rows contain submitter PII). Anon may INSERT contact_submissions
    # and seller_leads only; gov_submissions / realestate_submissions have no
    # anon policy and must be inserted via a service-role API route.
    for t in ("contact_submissions", "seller_leads",
              "gov_submissions", "realestate_submissions"):
        p += crud(t, PA, PA, PA, PA)
    for t in ("contact_submissions", "seller_leads"):
        p.append(pol(t, "insert", roles="anon",
                     name=f"public_{t}_insert_anon", check="true"))
    return p

# -------------------------------------------------------------------- main --
HEADER = """-- ============================================================================
-- 0001_full_schema.sql — full schema recreation (ALL-IN-ONE, FRESH DB ONLY)
-- ============================================================================
-- Generated by supabase/scripts/generate_full_schema.py from
-- types/database.ts (the generated Supabase types are the only surviving
-- description of the original database). Policies are adapted from
-- supabase/reference/rls_hardening_original.sql, which is kept for reference
-- only — DO NOT run it; on a fresh database this file is the only migration.
--
-- WARNINGS
--  1. FRESH / TEST DATABASE ONLY. This recreates structure, not data.
--     Migrating production data is a separate job (export/import or
--     pg_dump/restore) and must be planned and rehearsed on its own.
--  2. BACK UP FIRST if the target project holds anything you care about.
--     "create table if not exists" will silently keep a pre-existing table
--     with different columns, and the FK/policy statements below would then
--     fail or, worse, half-apply. Run this on an empty public schema.
--  3. Assumes a Supabase project (auth schema, auth.uid()/auth.jwt(),
--     anon/authenticated/service_role roles). Plain Postgres needs those
--     stubbed first.
--  4. SERVICE ROLE BYPASSES RLS. API routes using SUPABASE_SERVICE_ROLE_KEY
--     are unaffected by every policy here; their safety depends entirely on
--     validation in the route code. is_service_role() is provided for
--     explicit checks, it is not a substitute.
--  5. Anon INSERT is allowed on contact_submissions, seller_leads and
--     (constrained, unapproved, no user) membership_requests ONLY, for the
--     public forms. That is a spam/abuse surface: prefer inserting through
--     a rate-limited service-role API route and dropping the anon policies.
--     gov_submissions / realestate_submissions deliberately have no anon
--     policy.
--  6. Storage buckets (e.g. 'contracts') have separate policies on
--     storage.objects — NOT covered here; audit/create them separately.
--  7. custom_access_token_hook is a no-op placeholder. Do not enable it as
--     the project auth hook until its claims are designed (see below).
--
-- CONTENTS: {tables} tables, {cols} columns, {fks} foreign keys,
-- {indexes} indexes (incl. 5 unique), 15 functions, {policies} RLS policies.
-- Idempotent where possible: create table/index if not exists, drop policy/
-- trigger if exists before create, FK adds guarded by duplicate_object.
-- Re-running on a database this file already built should be a no-op;
-- re-running on a DIFFERENT pre-existing schema is not supported (see 2).
--
-- GUESSES (types/database.ts cannot express these; review before relying):
--  * Column types: id/*_id -> uuid except tracking_id, the public-form
--    submission_id columns and audit entity_id/record_id (text, polymorphic
--    or human-readable); *_by -> uuid; *_at, deadline, period_start/end,
--    start/end_date, last_updated -> timestamptz (originals may have been
--    date); number -> numeric except revision_number, contract_count,
--    bedrooms (integer); Json -> jsonb. No string[] columns exist in the
--    types, so no text[] columns are created.
--  * Nullability follows Row types exactly; defaults follow Insert
--    optionality plus sensible status defaults (pending/new/draft/
--    assigned), role defaults (viewer/member), boolean defaults, '{{}}' for
--    non-null jsonb, and a random hex default for invitations.token.
--    Status vocabularies are unknown, so status columns have NO check
--    constraints; only profiles.role / invitations.role are checked against
--    owner/admin/manager/member/client/vendor/auditor/viewer.
--  * PKs: id uuid default gen_random_uuid() on 26 tables; profiles.id has
--    no default and references auth.users(id) on delete cascade;
--    app_admins/platform_admins PK is user_id; admin_users has no PK (a
--    user may hold platform + per-org rows) but unique partial indexes on
--    (user_id, org_id) / (user_id where org_id is null).
--  * Extra uniques guessed: invitations.token, contracts.tracking_id,
--    service_requests.tracking_id (partial), contract_payments.contract_id
--    (isOneToOne in the types), profiles lower(email) (partial),
--    contract_vendors (contract_id, vendor_id) (partial).
--  * FKs are exactly the Relationships in the types (de-duplicated) plus
--    profiles.id -> auth.users. User-ish columns with no relationship
--    (created_by, client_id, owner_id, submitted_by, parent_submission_id,
--    admin-table user_id, ...) get NO foreign key, matching the original
--    as far as the types show; add FKs deliberately if you want them.
--    ON DELETE actions are guessed (see FK section).
--  * generate_tracking_id format (PREFIX-YYYYMMDD-XXXXXXXX),
--    report_checksum_sha256 payload hashing, and the no-op
--    custom_access_token_hook are reconstructions, not recovered originals.
--  * updated_at/last_updated triggers maintain those columns on update.
-- ============================================================================

-- No extensions required: gen_random_uuid() and sha256() are core
-- Postgres 14+ (Supabase is 15+), so this file has no pgcrypto dependency.
"""

SEED_SQL = """
-- ============================================================================
-- SEED: none. No fake users or rows are inserted by this migration.
-- Bootstrap the first platform admin AFTER that person signs up through the
-- app (auth.users row must exist first). Run manually in the SQL editor,
-- replacing the placeholder email; see supabase/README.md for the full
-- template including the profiles row.
--
--   insert into public.platform_admins (user_id)
--   select id from auth.users where email = 'you@example.com'
--   on conflict (user_id) do nothing;
--   insert into public.app_admins (user_id)
--   select id from auth.users where email = 'you@example.com'
--   on conflict (user_id) do nothing;
--   insert into public.admin_users (user_id, role)
--   select id, 'admin' from auth.users where email = 'you@example.com';
--   -- (admin_users has no PK; run once, or guard with NOT EXISTS.)
-- ============================================================================
"""

def main():
    tables = parse(TYPES.read_text(encoding="utf-8"))
    names = [t["name"] for t in tables]
    assert names == EXPECTED, f"table mismatch:\n{names}\nvs\n{EXPECTED}"
    cols = sum(len(t["cols"]) for t in tables)
    fk_sql, fk_n = fk_ddl(tables)
    idx_sql, idx_n = index_ddl(tables)
    policies = policy_ddl()

    parts = [HEADER.format(tables=len(tables), cols=cols, fks=fk_n,
                           indexes=idx_n, policies=len(policies))]
    parts.append("-- ============================ tables ============================")
    parts += [table_ddl(t) for t in tables]
    parts.append("-- ========================= foreign keys =========================")
    parts.append(fk_sql)
    parts.append("-- ============================ indexes ===========================")
    parts.append(idx_sql)
    parts.append("-- =========================== functions ==========================")
    parts.append(FUNCTIONS_SQL.strip())
    parts.append(trigger_ddl())
    parts.append(PROFILE_GUARD_SQL.strip())
    parts.append("-- ============================== RLS =============================")
    parts.append("-- Enable RLS on every table. With RLS enabled and no matching\n"
                 "-- policy, anon/authenticated get nothing; service_role\n"
                 "-- bypasses RLS entirely (BYPASSRLS), see header note 4.")
    parts += [f"alter table public.{t['name']} enable row level security;"
              for t in tables]
    parts.append("-- Table privileges. RLS policies above/below still decide\n"
                 "-- which rows each role can touch; these grants only make\n"
                 "-- the tables reachable. audit_logs is select/insert only\n"
                 "-- for authenticated (append-only).")
    parts.append("grant usage on schema public to anon, authenticated, service_role;")
    parts.append("grant select, insert, update, delete on all tables in schema public "
                 "to authenticated;")
    parts.append("revoke update, delete on public.audit_logs from authenticated;")
    parts.append("grant all on all tables in schema public to service_role;")
    parts.append("grant insert on public.contact_submissions, "
                 "public.seller_leads, public.membership_requests to anon;")
    parts.append("-- Policies (adapted from reference/rls_hardening_original.sql:\n"
                 "-- platform admin full access except append-only audit_logs;\n"
                 "-- org members own-org rows; vendor own contracts/payments\n"
                 "-- (payments read-only for the vendor); client own service\n"
                 "-- requests and reports; anon insert only on the three\n"
                 "-- public-form tables named in the header).")
    parts += policies
    parts.append(SEED_SQL.strip())
    parts.append("-- End of 0001_full_schema.sql. Verification queries and the\n"
                 "-- first-admin bootstrap template: supabase/README.md")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
    print(f"wrote {OUT}")
    print(f"tables={len(tables)} columns={cols} fks={fk_n} "
          f"indexes={idx_n} policies={len(policies)} functions=15")

if __name__ == "__main__":
    sys.exit(main())
