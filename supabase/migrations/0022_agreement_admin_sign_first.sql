-- ============================================================================
-- 0022_agreement_admin_sign_first.sql — iVIbeZ (prime) signs first, then
-- the contractor countersigns; the final signed copy is filed into the
-- contractor portal (contractor_documents) and tracked in admin.
-- Idempotent; safe to re-run. Run in ivibez-test first, then production.
-- Also appended to 0001_full_schema.sql (one-file production).
--
-- What this adds:
--   * Template default prime signer (name + title) so the admin sign
--     panel is prefilled; the admin still types/confirms the signature
--     on every send.
--   * Per-agreement prime signature snapshot: name, title, email,
--     signed_by, signed_at, signed_ip — stamped BEFORE the signing
--     link is emailed. A guard trigger refuses to put an agreement
--     into 'sent' without a prime signature (legacy rows already sent
--     are untouched; resending one requires signing first, which the
--     API stamps in the same update).
--   * Final-copy filing: on countersignature the app generates the
--     fully-signed branded PDF, uploads it to the private
--     contractor-documents bucket and inserts an approved
--     contractor_documents row (doc_type 'agreement', agreement_id
--     set, unique per agreement) so it appears in the contractor
--     portal Documents list with preview/download, and in admin.
--     final_document_id / final_storage_path / final_filed_at on the
--     agreement track it; admin can re-file if an upload ever fails.
-- Needs: 0021 (contractor_agreements, contractor_documents, bucket).
-- ============================================================================

-- ===================== Template default prime signer =======================

alter table public.contractor_agreement_templates
  add column if not exists prime_signer_name text,
  add column if not exists prime_signer_title text;

comment on column public.contractor_agreement_templates.prime_signer_name is
  'Default iVIbeZ signer name prefilled in the admin sign-first panel. Each sent agreement snapshots its own prime signature.';
comment on column public.contractor_agreement_templates.prime_signer_title is
  'Default iVIbeZ signer title (e.g. CEO) shown under the prime signature in the PDF.';

-- ===================== Per-agreement prime signature =======================

alter table public.contractor_agreements
  add column if not exists prime_signer_name text,
  add column if not exists prime_signer_title text,
  add column if not exists prime_signer_email text,
  add column if not exists prime_signed_by uuid,
  add column if not exists prime_signed_at timestamptz,
  add column if not exists prime_signed_ip text,
  add column if not exists final_document_id uuid
    references public.contractor_documents(id) on delete set null,
  add column if not exists final_storage_path text,
  add column if not exists final_filed_at timestamptz;

comment on column public.contractor_agreements.prime_signer_name is
  'Typed legal name of the iVIbeZ admin who signed for the prime BEFORE the agreement was emailed to the contractor.';
comment on column public.contractor_agreements.prime_signed_at is
  'When the prime signed. The contractor countersignature is signer_name/signed_at.';
comment on column public.contractor_agreements.final_document_id is
  'contractor_documents row holding the final fully-signed PDF filed in the contractor portal. Null until countersigned/filed.';

create index if not exists idx_contractor_agreements_final_doc
  on public.contractor_agreements(final_document_id)
  where final_document_id is not null;

-- ============ Final copy link on contractor_documents (unique) ============

alter table public.contractor_documents
  add column if not exists agreement_id uuid
    references public.contractor_agreements(id) on delete set null;

comment on column public.contractor_documents.agreement_id is
  'Set when this document is the final fully-signed PDF auto-filed from a contractor_agreements e-sign. One final copy per agreement.';

create unique index if not exists uq_contractor_documents_agreement
  on public.contractor_documents(agreement_id)
  where agreement_id is not null;

-- ================= Guard: no 'sent' without prime signature ===============
-- Fires on insert/update into status 'sent' only, so legacy sent rows,
-- declines, revokes and countersignatures of legacy agreements are not
-- blocked. Resend stamps the prime signature in the same UPDATE, so it
-- passes. Direct PostgREST writes by an admin are held to the same rule.

create or replace function public.contractor_agreement_prime_sign_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'sent'
     and (new.prime_signer_name is null or btrim(new.prime_signer_name) = ''
          or new.prime_signed_at is null) then
    raise exception
      'Sign for iVIbeZ Solutions first: an agreement cannot be sent to the contractor without the prime signature (prime_signer_name + prime_signed_at).'
      using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function public.contractor_agreement_prime_sign_guard() from public;

drop trigger if exists trg_contractor_agreement_prime_sign_guard
  on public.contractor_agreements;
create trigger trg_contractor_agreement_prime_sign_guard
  before insert or update on public.contractor_agreements
  for each row execute function public.contractor_agreement_prime_sign_guard();

-- ============================================================================
-- Verification (ivibez-test first):
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'contractor_agreements'
--      and (column_name like 'prime%' or column_name like 'final%')
--    order by 1;
--   -- final_document_id, final_filed_at, final_storage_path,
--   -- prime_signed_at, prime_signed_by, prime_signed_ip,
--   -- prime_signer_email, prime_signer_name, prime_signer_title
--   select tgname from pg_trigger
--    where tgname = 'trg_contractor_agreement_prime_sign_guard';
-- End of 0022_agreement_admin_sign_first.sql
-- ============================================================================
