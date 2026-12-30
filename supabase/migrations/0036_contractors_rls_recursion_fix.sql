-- ============================================================================
-- 0036_contractors_rls_recursion_fix.sql
-- Fix: "infinite recursion detected in policy for relation contractors"
--
-- Root cause (0035, section 8): visibility_contractors_select contained
-- subqueries against public.contractors itself ("mine" / "c2" — the
-- earliest-unclaimed-email-match branch). Postgres applies the SELECT
-- policy to those subqueries too, which re-enter the same policy
-- forever, so EVERY authenticated read of contractors failed — the
-- contractor portal showed the recursion error and "Get set up".
--
-- Fix: move the whole email-claim branch into a SECURITY DEFINER
-- helper. Queries inside it run as the function owner (postgres in
-- Supabase, which bypasses RLS), so they never re-enter the policy.
-- The policy itself now contains no subquery against contractors (or
-- profiles) at all — only direct column checks plus helper calls.
-- Semantics are unchanged from 0035:
--   * platform admin: all contractors
--   * contractor principal: own row (profile_id = auth.uid())
--   * org owner/admin: org-wide; manager: only contractors they created
--   * unclaimed record: visible only to a login with the same email,
--     only the earliest such record, and only when that login has no
--     linked contractor row and no active team membership
--   * team member: own company's row (contractors_select_team_member,
--     re-asserted below; it already used a security-definer helper)
-- No other contractor/company becomes visible to anyone.
--
-- Idempotent; safe to re-run, including after a partial 0035 run.
-- Run in ivibez-test first, verify contractor portal loads, then
-- production. No app deploy required (SQL-only fix).
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. Email-claim helper (security definer: no RLS re-entry, no recursion)
-- ----------------------------------------------------------------------------
create or replace function public.contractor_email_claim_visible(
  p_contractor_id uuid,
  p_profile_id uuid,
  p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and p_profile_id is null
     and lower(coalesce(p_email, '')) <> ''
     and lower(coalesce(p_email, '')) = lower(coalesce(
           (select p.email from public.profiles p
             where p.id = auth.uid()), ''))
     and not exists (select 1 from public.contractors mine
                      where mine.profile_id = auth.uid())
     and not exists (select 1
                       from public.contractor_team_members m
                      where m.profile_id = auth.uid()
                        and m.status = 'active')
     and p_contractor_id = (select c2.id from public.contractors c2
                             where c2.profile_id is null
                               and lower(coalesce(c2.email, '')) =
                                   lower(coalesce(
                                     (select p2.email from public.profiles p2
                                       where p2.id = auth.uid()), ''))
                             order by c2.created_at asc, c2.id asc
                             limit 1)
$$;

revoke all on function
  public.contractor_email_claim_visible(uuid, uuid, text) from public;
grant execute on function
  public.contractor_email_claim_visible(uuid, uuid, text)
  to authenticated, service_role;


-- ----------------------------------------------------------------------------
-- 2. Re-assert the team helpers as security definer (0035 definitions;
--    harmless if already present, repairs them if a partial run or an
--    older definition left them security-invoker)
-- ----------------------------------------------------------------------------
create or replace function public.is_contractor_principal(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractors c
    where c.id = p_contractor_id
      and c.profile_id = auth.uid())
$$;

create or replace function public.is_contractor_team_member(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractor_team_members m
    where m.contractor_id = p_contractor_id
      and m.profile_id = auth.uid()
      and m.status = 'active')
$$;

revoke all on function public.is_contractor_principal(uuid),
  public.is_contractor_team_member(uuid) from public;
grant execute on function public.is_contractor_principal(uuid),
  public.is_contractor_team_member(uuid) to authenticated, service_role;


-- ----------------------------------------------------------------------------
-- 3. Contractors SELECT policy: no self-referencing subqueries
-- ----------------------------------------------------------------------------
drop policy if exists visibility_contractors_select on public.contractors;
create policy visibility_contractors_select on public.contractors
  for select to authenticated
  using (public.is_platform_admin()
         or profile_id = auth.uid()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and created_by = auth.uid())))
         or public.contractor_email_claim_visible(id, profile_id, email));

-- Team member reads only their own company's row (unchanged from 0035).
drop policy if exists contractors_select_team_member on public.contractors;
create policy contractors_select_team_member on public.contractors
  for select to authenticated
  using (public.is_contractor_team_member(id));


-- ============================================================================
-- Verify (run after, in ivibez-test first):
--   -- As contractor principal JWT: exactly 1 row (own company), no error.
--   select id, company_name from public.contractors;
--   -- As team-member JWT: exactly 1 row (their company).
--   -- As org admin JWT: org roster. As manager: only created_by = self.
--   -- As employee/client JWT: 0 rows (unless unclaimed email match).
--   -- Policy must contain no subquery on contractors:
--   select policyname, qual from pg_policies
--    where schemaname = 'public' and tablename = 'contractors';
-- End of 0036_contractors_rls_recursion_fix.sql
-- ============================================================================
