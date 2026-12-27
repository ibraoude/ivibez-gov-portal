


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_graphql" WITH SCHEMA "graphql";






CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE OR REPLACE FUNCTION "public"."activate_contract_when_vendor_assigned"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin

  if NEW.vendor_id is not null and OLD.vendor_id is null then
    update contracts
    set status = 'active'
    where id = NEW.id;
  end if;

  return NEW;

end;
$$;


ALTER FUNCTION "public"."activate_contract_when_vendor_assigned"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_contract_changes"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
begin

  if (tg_op = 'INSERT') then
    insert into public.audit_logs (
      table_name,
      record_id,
      action,
      new_data,
      changed_by
    )
    values (
      'contracts',
      new.id,
      'INSERT',
      to_jsonb(new),
      auth.uid()
    );
    return new;
  end if;

  if (tg_op = 'UPDATE') then
    insert into public.audit_logs (
      table_name,
      record_id,
      action,
      old_data,
      new_data,
      changed_by
    )
    values (
      'contracts',
      new.id,
      'UPDATE',
      to_jsonb(old),
      to_jsonb(new),
      auth.uid()
    );
    return new;
  end if;

  if (tg_op = 'DELETE') then
    insert into public.audit_logs (
      table_name,
      record_id,
      action,
      old_data,
      changed_by
    )
    values (
      'contracts',
      old.id,
      'DELETE',
      to_jsonb(old),
      auth.uid()
    );
    return old;
  end if;

  return null;

end;
$$;


ALTER FUNCTION "public"."audit_contract_changes"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_logs_immutable_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    AS $$
begin
  if public.is_service_role() then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op in ('UPDATE','DELETE') then
    raise exception 'audit_logs are immutable (no % allowed)', tg_op
      using errcode = '42501';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."audit_logs_immutable_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."current_org_id"() RETURNS "uuid"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select org_id
  from public.profiles
  where id = auth.uid();
$$;


ALTER FUNCTION "public"."current_org_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."current_role"() RETURNS "text"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select role
  from public.profiles
  where id = auth.uid();
$$;


ALTER FUNCTION "public"."current_role"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."custom_access_token_hook"("event" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    AS $$
declare
  claims jsonb;
  org uuid;
  role text;
begin
  select org_id, role
  into org, role
  from public.profiles
  where id = (event->>'user_id')::uuid;

  claims := event->'claims';

  claims := jsonb_set(claims, '{org_id}', to_jsonb(org));
  claims := jsonb_set(claims, '{role}', to_jsonb(role));

  return jsonb_set(event, '{claims}', claims);
end;
$$;


ALTER FUNCTION "public"."custom_access_token_hook"("event" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."generate_tracking_id"("prefix" "text" DEFAULT 'GOV'::"text") RETURNS "text"
    LANGUAGE "plpgsql"
    AS $$
declare
  d text := to_char(now(), 'YYYYMMDD');
  r text := upper(substr(encode(gen_random_bytes(4), 'hex'), 1, 6));
  t text := prefix || '-' || d || '-' || r;
begin
  return t;
end;
$$;


ALTER FUNCTION "public"."generate_tracking_id"("prefix" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  insert into public.profiles (
    id,
    email,
    first_name,
    last_name,
    phone,
    role,
    company,
    address_line1,
    address_line2,
    city,
    state,
    postal_code,
    country,
    country_code,
    org_id,
    created_at,
    updated_at
  )
  values (
    new.id,
    new.email,
    new.raw_user_meta_data ->> 'first_name',
    new.raw_user_meta_data ->> 'last_name',
    new.raw_user_meta_data ->> 'phone',
    coalesce(new.raw_user_meta_data ->> 'role', 'vendor'),
    new.raw_user_meta_data ->> 'company',
    new.raw_user_meta_data ->> 'address_line1',
    new.raw_user_meta_data ->> 'address_line2',
    new.raw_user_meta_data ->> 'city',
    new.raw_user_meta_data ->> 'state',
    new.raw_user_meta_data ->> 'postal_code',
    new.raw_user_meta_data ->> 'country',
    new.raw_user_meta_data ->> 'country_code',
    null,
    now(),
    now()
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_platform_admin"() RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists (
    select 1
    from public.platform_admins
    where user_id = auth.uid()
  );
$$;


ALTER FUNCTION "public"."is_platform_admin"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_service_role"() RETURNS boolean
    LANGUAGE "sql" STABLE
    AS $$
  select coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role';
$$;


ALTER FUNCTION "public"."is_service_role"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."mark_contract_paid"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin

  update contracts
  set status = 'paid'
  where id = NEW.contract_id;

  return NEW;

end;
$$;


ALTER FUNCTION "public"."mark_contract_paid"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."my_org_id"() RETURNS "uuid"
    LANGUAGE "sql" STABLE
    AS $$
  select org_id from profiles where id = auth.uid()
$$;


ALTER FUNCTION "public"."my_org_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."my_profile_context"() RETURNS TABLE("org_id" "uuid", "role" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    SET "row_security" TO 'off'
    AS $$
  select p.org_id, p.role
  from public.profiles p
  where p.id = auth.uid()
$$;


ALTER FUNCTION "public"."my_profile_context"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."my_role"() RETURNS "text"
    LANGUAGE "sql" STABLE
    AS $$
  select role from profiles where id = auth.uid()
$$;


ALTER FUNCTION "public"."my_role"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_locked_report_changes"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  -- If report is locked, block any update/delete
  if old.locked_at is not null or old.status = 'locked' then
    raise exception 'Report is locked and cannot be modified';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."prevent_locked_report_changes"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."report_checksum_sha256"("payload" "jsonb") RETURNS "text"
    LANGUAGE "sql"
    AS $$
  select encode(digest(payload::text, 'sha256'), 'hex');
$$;


ALTER FUNCTION "public"."report_checksum_sha256"("payload" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_tracking_id"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  if new.tracking_id is null or new.tracking_id = '' then
    new.tracking_id := public.generate_tracking_id('GOV');
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."set_tracking_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_company_from_org"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
declare
  org_name text;
begin

  if new.org_id is null then
    return new;
  end if;

  select name
  into org_name
  from organizations
  where id = new.org_id;

  new.company := org_name;

  return new;

end;
$$;


ALTER FUNCTION "public"."sync_company_from_org"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_profile_company_from_org"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  org_name text;
begin
  if new.org_id is null then
    new.company := null;
    return new;
  end if;

  select name
  into org_name
  from public.organizations
  where id = new.org_id;

  new.company := org_name;
  return new;
end;
$$;


ALTER FUNCTION "public"."sync_profile_company_from_org"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_profiles_when_org_name_changes"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  update public.profiles
  set company = new.name
  where org_id = new.id;

  return new;
end;
$$;


ALTER FUNCTION "public"."sync_profiles_when_org_name_changes"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_contract_on_submission"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  update contracts
  set completion_status = 'submitted',
      submitted_at = now()
  where id = new.contract_id;

  return new;
end;
$$;


ALTER FUNCTION "public"."update_contract_on_submission"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_contract_status_on_approval"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin

  if NEW.completion_status = 'approved' then
    update contracts
    set status = 'approved'
    where id = NEW.contract_id;
  end if;

  return NEW;

end;
$$;


ALTER FUNCTION "public"."update_contract_status_on_approval"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_contract_status_on_submission"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin

  update contracts
  set status = 'pending_review'
  where id = NEW.contract_id;

  return NEW;

end;
$$;


ALTER FUNCTION "public"."update_contract_status_on_submission"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_last_updated"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.last_updated = NOW();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_last_updated"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_updated_at_column"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."update_updated_at_column"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."admin_users" (
    "user_id" "uuid" NOT NULL,
    "added_at" timestamp with time zone DEFAULT "now"(),
    "role" "text",
    "org_id" "uuid"
);


ALTER TABLE "public"."admin_users" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."app_admins" (
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."app_admins" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."audit_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "table_name" "text" NOT NULL,
    "record_id" "uuid" NOT NULL,
    "action" "text" NOT NULL,
    "old_data" "jsonb",
    "new_data" "jsonb",
    "changed_by" "uuid",
    "changed_at" timestamp with time zone DEFAULT "now"(),
    "org_id" "uuid",
    "client_id" "uuid",
    "user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "entity_type" "text",
    "entity_id" "text"
);


ALTER TABLE "public"."audit_logs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contact_submissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "email" "text" NOT NULL,
    "phone" "text",
    "message" "text",
    "service_interest" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "first_name" "text",
    "last_name" "text",
    "page_url" "text",
    "referrer" "text",
    "user_agent" "text",
    "submission_id" "uuid"
);


ALTER TABLE "public"."contact_submissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_activity" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid" NOT NULL,
    "actor_id" "uuid",
    "actor_email" "text",
    "activity_type" "text" NOT NULL,
    "note" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "details" "text"
);


ALTER TABLE "public"."contract_activity" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_completion_documents" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid" NOT NULL,
    "submission_id" "uuid",
    "uploaded_by" "uuid" NOT NULL,
    "file_name" "text" NOT NULL,
    "file_path" "text" NOT NULL,
    "file_url" "text",
    "document_type" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."contract_completion_documents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_completion_submissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid" NOT NULL,
    "submitted_by" "uuid" NOT NULL,
    "completion_notes" "text",
    "work_summary" "text",
    "start_date" "date",
    "end_date" "date",
    "total_hours" numeric,
    "materials_used" "text",
    "status" "text" DEFAULT 'submitted'::"text" NOT NULL,
    "admin_review_notes" "text",
    "owner_review_notes" "text",
    "submitted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "reviewed_at" timestamp with time zone,
    "reviewed_by" "uuid",
    "owner_approved_at" timestamp with time zone,
    "owner_approved_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "revision_number" integer DEFAULT 1,
    "parent_submission_id" "uuid"
);


ALTER TABLE "public"."contract_completion_submissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_deliverables" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid",
    "uploaded_by" "uuid",
    "file_path" "text",
    "description" "text",
    "created_at" timestamp without time zone DEFAULT "now"()
);


ALTER TABLE "public"."contract_deliverables" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_expense_submissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid",
    "vendor_id" "uuid",
    "description" "text",
    "amount" numeric,
    "receipt_file" "text",
    "status" "text" DEFAULT 'submitted'::"text",
    "submitted_at" timestamp with time zone DEFAULT "now"(),
    "reviewed_at" timestamp with time zone,
    "reviewed_by" "uuid",
    "paid" boolean DEFAULT false,
    "paid_at" timestamp with time zone,
    "paid_by" "uuid"
);


ALTER TABLE "public"."contract_expense_submissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_milestones" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "request_id" "uuid",
    "title" "text" NOT NULL,
    "completed" boolean DEFAULT false,
    "completed_at" timestamp with time zone
);


ALTER TABLE "public"."contract_milestones" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_opportunities" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "title" "text" NOT NULL,
    "agency" "text",
    "naics" "text",
    "stage" "text" DEFAULT 'Identified'::"text",
    "deadline" "date",
    "estimated_value" numeric,
    "notes" "text",
    "created_at" timestamp without time zone DEFAULT "now"(),
    "proposal_path" "text"
);


ALTER TABLE "public"."contract_opportunities" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_payments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid",
    "submission_id" "uuid",
    "amount" numeric,
    "payment_method" "text",
    "paid_at" timestamp with time zone DEFAULT "now"(),
    "paid_by" "uuid",
    "vendor_id" "uuid" NOT NULL,
    "payment_status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."contract_payments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_updates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "request_id" "uuid",
    "update_text" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "created_by" "uuid"
);


ALTER TABLE "public"."contract_updates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contract_vendors" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_id" "uuid",
    "vendor_id" "uuid",
    "role" "text" DEFAULT 'primary_vendor'::"text",
    "assignment_status" "text" DEFAULT 'assigned'::"text",
    "assigned_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."contract_vendors" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contracts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "contract_number" "text" NOT NULL,
    "tracking_id" "text" NOT NULL,
    "source_request_id" "uuid" DEFAULT "gen_random_uuid"(),
    "source_type" "text" NOT NULL,
    "gov_type" "text",
    "title" "text",
    "description" "text",
    "status" "text" DEFAULT 'active'::"text",
    "progress_percentage" integer DEFAULT 0,
    "final_amount" numeric,
    "period_of_performance" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "period_start" "date",
    "period_end" "date",
    "last_updated" timestamp with time zone DEFAULT "now"() NOT NULL,
    "owner_id" "uuid",
    "service_request_id" "uuid",
    "admin_status" "text",
    "org_id" "uuid",
    "client_id" "uuid",
    "awarded_by" "uuid",
    "awarded_at" timestamp with time zone,
    "vendor_id" "uuid",
    "contract_description" "text",
    "payment_status" "text" DEFAULT 'unpaid'::"text",
    "completion_status" "text" DEFAULT 'not_submitted'::"text",
    "approved_for_payment" boolean DEFAULT false NOT NULL,
    "paid_at" timestamp with time zone,
    "paid_by" "uuid",
    "owner_approved_at" timestamp with time zone,
    "owner_approved_by" "uuid",
    "admin_reviewed_at" timestamp with time zone,
    "admin_reviewed_by" "uuid",
    "submitted_at" timestamp without time zone,
    "reviewed_at" timestamp without time zone,
    "approved_by" "uuid",
    "deliverables_submitted" boolean DEFAULT false,
    CONSTRAINT "contracts_source_type_check" CHECK (("source_type" = ANY (ARRAY['request'::"text", 'manual'::"text"]))),
    CONSTRAINT "contracts_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'active'::"text", 'paused'::"text", 'completed'::"text", 'terminated'::"text", 'at_risk'::"text", 'closed'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."contracts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."deals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "property_name" "text",
    "purchase_price" numeric,
    "rehab_cost" numeric,
    "arv" numeric,
    "created_at" timestamp without time zone DEFAULT "now"()
);


ALTER TABLE "public"."deals" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gov_submissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "submission_id" "text",
    "first_name" "text",
    "last_name" "text",
    "organization_name" "text",
    "email" "text",
    "phone" "text",
    "role_type" "text",
    "role_other" "text",
    "request_type" "text",
    "naics_code" "text",
    "preferred_contact_time" "text",
    "project_scope" "text",
    "page_url" "text",
    "referrer" "text",
    "user_agent" "text",
    "status" "text" DEFAULT 'New'::"text",
    "created_at" timestamp without time zone DEFAULT "now"(),
    "lead_type" "text"
);


ALTER TABLE "public"."gov_submissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."invitations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "role" "text" DEFAULT 'officer'::"text" NOT NULL,
    "token" "text",
    "invited_by" "uuid" NOT NULL,
    "accepted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "expires_at" timestamp with time zone,
    "revoked_at" timestamp with time zone
);


ALTER TABLE "public"."invitations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."membership_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "org_id" "uuid",
    "status" "text" DEFAULT 'pending'::"text",
    "requested_at" timestamp without time zone DEFAULT "now"(),
    "approved_at" timestamp without time zone,
    "approved_by" "uuid"
);


ALTER TABLE "public"."membership_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."organizations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "created_by" "uuid" NOT NULL,
    "agency_type" "text",
    "gov_domain" "text",
    "normalized_name" "text" GENERATED ALWAYS AS ("lower"("regexp_replace"(TRIM(BOTH FROM "name"), '\s+'::"text", ' '::"text", 'g'::"text"))) STORED,
    "legal_name" "text",
    "email" "text" NOT NULL,
    "phone" "text",
    "website" "text",
    "logo_url" "text",
    "address_line1" "text",
    "address_line2" "text",
    "city" "text" NOT NULL,
    "state" "text",
    "postal_code" "text",
    "country" "text" NOT NULL,
    "allow_self_registration" boolean DEFAULT false,
    "require_admin_approval" boolean DEFAULT true,
    "updated_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."organizations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."orgs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "agency_type" "text" NOT NULL,
    "gov_domain" "text" NOT NULL,
    "verification_status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."orgs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."platform_admins" (
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid"
);


ALTER TABLE "public"."platform_admins" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "first_name" "text",
    "last_name" "text",
    "phone" "text",
    "role" "text",
    "company" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "address_line1" "text",
    "address_line2" "text",
    "city" "text",
    "state" "text",
    "postal_code" "text",
    "country" "text",
    "country_code" "text",
    "email" "text",
    "org_id" "uuid",
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "full_name" "text" GENERATED ALWAYS AS ("btrim"(((COALESCE("first_name", ''::"text") || ' '::"text") || COALESCE("last_name", ''::"text")))) STORED
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."realestate_submissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "submission_id" "text",
    "email" "text",
    "phone" "text",
    "role_type" "text",
    "role_other" "text",
    "preferred_contact_time" "text",
    "project_scope" "text",
    "page_url" "text",
    "referrer" "text",
    "user_agent" "text",
    "status" "text" DEFAULT 'New'::"text",
    "created_at" timestamp without time zone DEFAULT "now"(),
    "lead_type" "text",
    "first_name" "text",
    "last_name" "text"
);


ALTER TABLE "public"."realestate_submissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "org_id" "uuid",
    "generated_by" "uuid",
    "report_type" "text" NOT NULL,
    "snapshot" "jsonb" NOT NULL,
    "contract_count" integer,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "approved_by" "uuid",
    "approved_at" timestamp with time zone,
    "locked_at" timestamp with time zone,
    "checksum" "text",
    "client_id" "uuid",
    CONSTRAINT "reports_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'approved'::"text", 'locked'::"text"])))
);


ALTER TABLE "public"."reports" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."seller_leads" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "first_name" "text",
    "last_name" "text",
    "email" "text",
    "cell_phone" "text",
    "work_phone" "text",
    "lead_source" "text",
    "property_address" "text",
    "city" "text",
    "state" "text",
    "zip" "text",
    "bedrooms" integer,
    "bathrooms" numeric,
    "property_sqft" integer,
    "lot_sqft" integer,
    "structural" "text",
    "mechanical" "text",
    "foundation" "text",
    "mortgage_payment" numeric,
    "tax_amount" numeric,
    "insurance_amount" numeric,
    "motivation" "text",
    "sell_timeline" "text",
    "asking_price" numeric,
    "deal_notes" "text",
    "lead_score" integer,
    "estimated_arv" numeric,
    "estimated_repairs" numeric,
    "suggested_offer" numeric,
    "estimated_profit" numeric,
    "property_api_source" "text",
    "property_api_payload" "jsonb"
);


ALTER TABLE "public"."seller_leads" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."service_request_activity" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "request_id" "uuid" NOT NULL,
    "stage" "text" NOT NULL,
    "note" "text",
    "actor_email" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."service_request_activity" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."service_request_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "request_id" "uuid" NOT NULL,
    "org_id" "uuid" NOT NULL,
    "stage" "text" NOT NULL,
    "note" "text",
    "actor_id" "uuid",
    "actor_email" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."service_request_events" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."service_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tracking_id" "text",
    "gov_type" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "submitted_by" "uuid" NOT NULL,
    "requester_email" "text",
    "title" "text",
    "description" "text",
    "form_data" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "admin_status" "text" DEFAULT 'submitted'::"text",
    "awarded" boolean DEFAULT false,
    "client_id" "uuid",
    "user_id" "uuid",
    "org_id" "uuid",
    CONSTRAINT "gov_service_requests_gov_type_check" CHECK (("gov_type" = ANY (ARRAY['federal'::"text", 'state'::"text", 'local'::"text"]))),
    CONSTRAINT "gov_service_requests_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'in_progress'::"text", 'completed'::"text", 'rejected'::"text"])))
);


ALTER TABLE "public"."service_requests" OWNER TO "postgres";


ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."app_admins"
    ADD CONSTRAINT "app_admins_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contact_submissions"
    ADD CONSTRAINT "contact_submissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_activity"
    ADD CONSTRAINT "contract_activity_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_completion_documents"
    ADD CONSTRAINT "contract_completion_documents_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_completion_submissions"
    ADD CONSTRAINT "contract_completion_submissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_deliverables"
    ADD CONSTRAINT "contract_deliverables_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_expense_submissions"
    ADD CONSTRAINT "contract_expense_submissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_milestones"
    ADD CONSTRAINT "contract_milestones_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_opportunities"
    ADD CONSTRAINT "contract_opportunities_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_payments"
    ADD CONSTRAINT "contract_payments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_updates"
    ADD CONSTRAINT "contract_updates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_vendors"
    ADD CONSTRAINT "contract_vendors_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_contract_number_key" UNIQUE ("contract_number");



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_tracking_id_key" UNIQUE ("tracking_id");



ALTER TABLE ONLY "public"."deals"
    ADD CONSTRAINT "deals_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "gov_service_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "gov_service_requests_tracking_id_key" UNIQUE ("tracking_id");



ALTER TABLE ONLY "public"."gov_submissions"
    ADD CONSTRAINT "gov_submissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."invitations"
    ADD CONSTRAINT "invitations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."invitations"
    ADD CONSTRAINT "invitations_token_key" UNIQUE ("token");



ALTER TABLE ONLY "public"."membership_requests"
    ADD CONSTRAINT "membership_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_normalized_name_unique" UNIQUE ("normalized_name");



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."orgs"
    ADD CONSTRAINT "orgs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."realestate_submissions"
    ADD CONSTRAINT "realestate_submissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."seller_leads"
    ADD CONSTRAINT "seller_leads_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."service_request_activity"
    ADD CONSTRAINT "service_request_activity_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."service_request_events"
    ADD CONSTRAINT "service_request_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contract_payments"
    ADD CONSTRAINT "unique_contract_payment" UNIQUE ("contract_id");



ALTER TABLE ONLY "public"."contract_completion_submissions"
    ADD CONSTRAINT "unique_contract_revision" UNIQUE ("contract_id", "revision_number");



CREATE INDEX "audit_logs_action_idx" ON "public"."audit_logs" USING "btree" ("action");



CREATE INDEX "audit_logs_created_at_idx" ON "public"."audit_logs" USING "btree" ("created_at" DESC);



CREATE INDEX "audit_logs_entity_idx" ON "public"."audit_logs" USING "btree" ("entity_type", "entity_id");



CREATE INDEX "audit_logs_metadata_gin_idx" ON "public"."audit_logs" USING "gin" ("metadata");



CREATE INDEX "audit_logs_org_id_created_at_idx" ON "public"."audit_logs" USING "btree" ("org_id", "created_at" DESC);



CREATE INDEX "audit_logs_org_id_idx" ON "public"."audit_logs" USING "btree" ("org_id");



CREATE INDEX "audit_logs_user_id_created_at_idx" ON "public"."audit_logs" USING "btree" ("user_id", "created_at" DESC);



CREATE UNIQUE INDEX "contract_revision_unique" ON "public"."contract_completion_submissions" USING "btree" ("contract_id", "revision_number");



CREATE INDEX "idx_created_at" ON "public"."contact_submissions" USING "btree" ("created_at");



CREATE INDEX "idx_invitations_status" ON "public"."invitations" USING "btree" ("org_id", "accepted_at", "revoked_at", "expires_at");



CREATE INDEX "idx_invites_token" ON "public"."invitations" USING "btree" ("token");



CREATE INDEX "idx_profiles_full_name" ON "public"."profiles" USING "gin" ("to_tsvector"('"simple"'::"regconfig", "full_name"));



CREATE INDEX "idx_service_request_events_created_at" ON "public"."service_request_events" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_service_request_events_org_id" ON "public"."service_request_events" USING "btree" ("org_id");



CREATE INDEX "idx_service_request_events_request_id" ON "public"."service_request_events" USING "btree" ("request_id");



CREATE INDEX "invitations_email_idx" ON "public"."invitations" USING "btree" ("email");



CREATE INDEX "invitations_org_id_idx" ON "public"."invitations" USING "btree" ("org_id");



CREATE UNIQUE INDEX "membership_requests_unique_pending" ON "public"."membership_requests" USING "btree" ("user_id", "org_id", "status");



CREATE UNIQUE INDEX "orgs_gov_domain_unique" ON "public"."orgs" USING "btree" ("gov_domain");



CREATE OR REPLACE TRIGGER "audit_contract_trigger" AFTER INSERT OR DELETE OR UPDATE ON "public"."contracts" FOR EACH ROW EXECUTE FUNCTION "public"."audit_contract_changes"();



CREATE OR REPLACE TRIGGER "contract_approval_trigger" AFTER UPDATE ON "public"."contract_completion_submissions" FOR EACH ROW EXECUTE FUNCTION "public"."update_contract_status_on_approval"();



CREATE OR REPLACE TRIGGER "contract_submission_trigger" AFTER INSERT ON "public"."contract_completion_submissions" FOR EACH ROW EXECUTE FUNCTION "public"."update_contract_on_submission"();



CREATE OR REPLACE TRIGGER "contract_vendor_trigger" AFTER UPDATE ON "public"."contracts" FOR EACH ROW EXECUTE FUNCTION "public"."activate_contract_when_vendor_assigned"();



CREATE OR REPLACE TRIGGER "sync_profile_company" BEFORE INSERT OR UPDATE OF "org_id" ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."sync_company_from_org"();



CREATE OR REPLACE TRIGGER "trg_audit_logs_immutable" BEFORE DELETE OR UPDATE ON "public"."audit_logs" FOR EACH ROW EXECUTE FUNCTION "public"."audit_logs_immutable_guard"();



CREATE OR REPLACE TRIGGER "trg_contract_completion_submissions_updated_at" BEFORE UPDATE ON "public"."contract_completion_submissions" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_contracts_updated_at" BEFORE UPDATE ON "public"."contracts" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_prevent_locked_report_changes" BEFORE DELETE OR UPDATE ON "public"."reports" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_locked_report_changes"();



CREATE OR REPLACE TRIGGER "trg_set_tracking_id" BEFORE INSERT ON "public"."service_requests" FOR EACH ROW EXECUTE FUNCTION "public"."set_tracking_id"();



CREATE OR REPLACE TRIGGER "trg_set_updated_at" BEFORE UPDATE ON "public"."service_requests" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_set_updated_at_org" BEFORE UPDATE ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_sync_profile_company_from_org" BEFORE INSERT OR UPDATE OF "org_id" ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."sync_profile_company_from_org"();



CREATE OR REPLACE TRIGGER "trg_sync_profiles_when_org_name_changes" AFTER UPDATE OF "name" ON "public"."organizations" FOR EACH ROW EXECUTE FUNCTION "public"."sync_profiles_when_org_name_changes"();



CREATE OR REPLACE TRIGGER "trigger_update_last_updated" BEFORE UPDATE ON "public"."contracts" FOR EACH ROW EXECUTE FUNCTION "public"."update_last_updated"();



CREATE OR REPLACE TRIGGER "update_profiles_updated_at" BEFORE UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "update_service_requests_updated_at" BEFORE UPDATE ON "public"."service_requests" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id");



ALTER TABLE ONLY "public"."admin_users"
    ADD CONSTRAINT "admin_users_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."app_admins"
    ADD CONSTRAINT "app_admins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."contract_activity"
    ADD CONSTRAINT "contract_activity_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_activity"
    ADD CONSTRAINT "contract_activity_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_completion_documents"
    ADD CONSTRAINT "contract_completion_documents_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_completion_documents"
    ADD CONSTRAINT "contract_completion_documents_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "public"."contract_completion_submissions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_completion_documents"
    ADD CONSTRAINT "contract_completion_documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_completion_submissions"
    ADD CONSTRAINT "contract_completion_submissions_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_completion_submissions"
    ADD CONSTRAINT "contract_completion_submissions_owner_approved_by_fkey" FOREIGN KEY ("owner_approved_by") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_completion_submissions"
    ADD CONSTRAINT "contract_completion_submissions_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_completion_submissions"
    ADD CONSTRAINT "contract_completion_submissions_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_deliverables"
    ADD CONSTRAINT "contract_deliverables_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_expense_submissions"
    ADD CONSTRAINT "contract_expense_submissions_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id");



ALTER TABLE ONLY "public"."contract_expense_submissions"
    ADD CONSTRAINT "contract_expense_submissions_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_expense_submissions"
    ADD CONSTRAINT "contract_expense_submissions_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_expense_submissions"
    ADD CONSTRAINT "contract_expense_submissions_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_milestones"
    ADD CONSTRAINT "contract_milestones_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."service_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_opportunities"
    ADD CONSTRAINT "contract_opportunities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_payments"
    ADD CONSTRAINT "contract_payments_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id");



ALTER TABLE ONLY "public"."contract_payments"
    ADD CONSTRAINT "contract_payments_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_payments"
    ADD CONSTRAINT "contract_payments_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "public"."contract_expense_submissions"("id");



ALTER TABLE ONLY "public"."contract_payments"
    ADD CONSTRAINT "contract_payments_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "public"."profiles"("id");



ALTER TABLE ONLY "public"."contract_updates"
    ADD CONSTRAINT "contract_updates_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."service_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_vendors"
    ADD CONSTRAINT "contract_vendors_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contract_vendors"
    ADD CONSTRAINT "contract_vendors_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_awarded_by_fkey" FOREIGN KEY ("awarded_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_service_request_id_fkey" FOREIGN KEY ("service_request_id") REFERENCES "public"."service_requests"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_source_request_id_fkey" FOREIGN KEY ("source_request_id") REFERENCES "public"."service_requests"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "contracts_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."deals"
    ADD CONSTRAINT "deals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "gov_service_requests_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."invitations"
    ADD CONSTRAINT "invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."invitations"
    ADD CONSTRAINT "invitations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."membership_requests"
    ADD CONSTRAINT "membership_requests_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."membership_requests"
    ADD CONSTRAINT "membership_requests_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."membership_requests"
    ADD CONSTRAINT "membership_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."orgs"
    ADD CONSTRAINT "orgs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."platform_admins"
    ADD CONSTRAINT "platform_admins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."contracts"
    ADD CONSTRAINT "profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."invitations"
    ADD CONSTRAINT "profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "profiles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_generated_by_fkey" FOREIGN KEY ("generated_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."reports"
    ADD CONSTRAINT "reports_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_request_activity"
    ADD CONSTRAINT "service_request_activity_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."service_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_request_events"
    ADD CONSTRAINT "service_request_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "public"."profiles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_request_events"
    ADD CONSTRAINT "service_request_events_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_request_events"
    ADD CONSTRAINT "service_request_events_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."service_requests"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "service_requests_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."service_requests"
    ADD CONSTRAINT "service_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



CREATE POLICY "Admin + Supervisor only" ON "public"."gov_submissions" FOR UPDATE USING (("auth"."uid"() IN ( SELECT "admin_users"."user_id"
   FROM "public"."admin_users"
  WHERE ("admin_users"."role" = ANY (ARRAY['admin'::"text", 'supervisor'::"text"])))));



CREATE POLICY "Admin + Supervisor only" ON "public"."realestate_submissions" FOR SELECT USING (("auth"."uid"() IN ( SELECT "admin_users"."user_id"
   FROM "public"."admin_users"
  WHERE ("admin_users"."role" = ANY (ARRAY['admin'::"text", 'supervisor'::"text"])))));



CREATE POLICY "Admin full access" ON "public"."contracts" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'admin'::"text")))));



CREATE POLICY "Admin full access - contracts" ON "public"."contracts" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "contracts"."org_id") AND ("profiles"."role" = 'admin'::"text")))));



CREATE POLICY "Admin only" ON "public"."gov_submissions" FOR DELETE USING (("auth"."uid"() IN ( SELECT "admin_users"."user_id"
   FROM "public"."admin_users"
  WHERE ("admin_users"."role" = 'admin'::"text"))));



CREATE POLICY "Admin only" ON "public"."realestate_submissions" FOR DELETE USING (("auth"."uid"() IN ( SELECT "admin_users"."user_id"
   FROM "public"."admin_users"
  WHERE ("admin_users"."role" = 'admin'::"text"))));



CREATE POLICY "Admin/Manager approve reports" ON "public"."reports" FOR UPDATE USING (((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "reports"."org_id") AND ("p"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))) AND ("status" = 'draft'::"text"))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "reports"."org_id") AND ("p"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))) AND ("status" = ANY (ARRAY['approved'::"text", 'locked'::"text"]))));



CREATE POLICY "Admin/Manager insert reports" ON "public"."reports" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "reports"."org_id") AND ("p"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "Admins can delete contracts" ON "public"."contract_updates" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can delete contracts" ON "public"."contracts" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can insert contracts" ON "public"."contract_updates" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can insert contracts" ON "public"."contracts" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can read admin_users" ON "public"."admin_users" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Admins can update contracts" ON "public"."contract_updates" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can update contracts" ON "public"."contracts" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can view all contracts" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins can view contracts" ON "public"."contract_updates" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins full access gov" ON "public"."gov_submissions" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"()))));



CREATE POLICY "Admins full access real" ON "public"."realestate_submissions" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"()))));



CREATE POLICY "Allow all admin users to read" ON "public"."gov_submissions" FOR SELECT USING (("auth"."uid"() IN ( SELECT "admin_users"."user_id"
   FROM "public"."admin_users")));



CREATE POLICY "Allow all admin users to read" ON "public"."realestate_submissions" FOR SELECT USING (("auth"."uid"() IN ( SELECT "admin_users"."user_id"
   FROM "public"."admin_users")));



CREATE POLICY "Allow anon insert gov" ON "public"."gov_submissions" FOR INSERT WITH CHECK (true);



CREATE POLICY "Allow anon insert real" ON "public"."realestate_submissions" FOR INSERT WITH CHECK (true);



CREATE POLICY "Allow public insert" ON "public"."contact_submissions" FOR INSERT TO "anon" WITH CHECK (true);



CREATE POLICY "Allow public insert" ON "public"."gov_submissions" FOR INSERT TO "anon" WITH CHECK (true);



CREATE POLICY "Allow public insert" ON "public"."realestate_submissions" FOR INSERT TO "anon" WITH CHECK (true);



CREATE POLICY "Auditor read only" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'auditor'::"text")))));



CREATE POLICY "Auditor read only - contracts" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "contracts"."org_id") AND ("profiles"."role" = 'auditor'::"text")))));



CREATE POLICY "Client can view own audit logs" ON "public"."audit_logs" FOR SELECT USING (("auth"."uid"() = "client_id"));



CREATE POLICY "Client can view own contracts" ON "public"."contracts" FOR SELECT USING (("auth"."uid"() = "client_id"));



CREATE POLICY "Client can view own reports" ON "public"."reports" FOR SELECT USING (("auth"."uid"() = "client_id"));



CREATE POLICY "Client can view own service requests" ON "public"."service_requests" FOR SELECT USING (("auth"."uid"() = "client_id"));



CREATE POLICY "Client read only" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'client'::"text")))));



CREATE POLICY "Client read only - contracts" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "contracts"."org_id") AND ("profiles"."role" = 'client'::"text")))));



CREATE POLICY "Manager select access" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'manager'::"text")))));



CREATE POLICY "Manager update - contracts" ON "public"."contracts" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "contracts"."org_id") AND ("profiles"."role" = 'manager'::"text")))));



CREATE POLICY "Manager update access" ON "public"."contracts" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = 'manager'::"text")))));



CREATE POLICY "Only admin can award" ON "public"."contracts" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "Org isolation - audit" ON "public"."audit_logs" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "audit_logs"."org_id")))));



CREATE POLICY "Org isolation - contracts" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "contracts"."org_id")))));



CREATE POLICY "Org isolation - reports" ON "public"."reports" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "reports"."org_id")))));



CREATE POLICY "Org roles can view org audit logs" ON "public"."audit_logs" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "audit_logs"."org_id") AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "Org roles can view org contracts" ON "public"."contracts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "contracts"."org_id") AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "Org roles can view org reports" ON "public"."reports" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "reports"."org_id") AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "Org roles can view org service requests" ON "public"."service_requests" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "service_requests"."org_id") AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "Prevent public select" ON "public"."contact_submissions" FOR SELECT TO "anon" USING (false);



CREATE POLICY "Prevent public select" ON "public"."gov_submissions" FOR SELECT TO "anon" USING (false);



CREATE POLICY "Prevent public select" ON "public"."realestate_submissions" FOR SELECT TO "anon" USING (false);



CREATE POLICY "Users can create organization" ON "public"."organizations" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Users can manage their own deals" ON "public"."deals" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can view own contracts" ON "public"."contracts" FOR SELECT USING ((("owner_id" = "auth"."uid"()) OR (EXISTS ( SELECT 1
   FROM "public"."app_admins"
  WHERE ("app_admins"."user_id" = "auth"."uid"())))));



CREATE POLICY "Users manage their own contracts" ON "public"."contract_opportunities" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "admin can read own row" ON "public"."app_admins" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."admin_users" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "admin_users_can_create_orgs" ON "public"."organizations" FOR INSERT WITH CHECK ((("auth"."uid"() IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"())))));



CREATE POLICY "admin_users_can_delete_orgs" ON "public"."organizations" FOR DELETE USING ((("auth"."uid"() IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"())))));



CREATE POLICY "admin_users_can_update_orgs" ON "public"."organizations" FOR UPDATE USING ((("auth"."uid"() IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"())))));



CREATE POLICY "admin_users_can_view_orgs" ON "public"."organizations" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"()))));



CREATE POLICY "admin_users_full_access_profiles" ON "public"."profiles" USING ((("auth"."uid"() IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"()))))) WITH CHECK ((("auth"."uid"() IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"())))));



CREATE POLICY "admin_users_manage_contracts" ON "public"."contracts" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"()))));



CREATE POLICY "admins can read all profiles" ON "public"."profiles" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"()))));



CREATE POLICY "admins can update all requests" ON "public"."service_requests" FOR UPDATE TO "authenticated" USING ((("submitted_by" = "auth"."uid"()) OR (EXISTS ( SELECT 1
   FROM "public"."app_admins" "a"
  WHERE ("a"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."app_admins" "a"
  WHERE ("a"."user_id" = "auth"."uid"()))));



CREATE POLICY "admins can view all completion documents" ON "public"."contract_completion_documents" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'owner'::"text"]))))));



CREATE POLICY "admins insert payments" ON "public"."contract_payments" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "admins review submissions" ON "public"."contract_completion_submissions" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."role" = ANY (ARRAY['owner'::"text", 'admin'::"text", 'manager'::"text"]))))));



CREATE POLICY "admins update payments" ON "public"."contract_payments" FOR UPDATE TO "authenticated" USING (("auth"."uid"() IN ( SELECT "profiles"."id"
   FROM "public"."profiles"
  WHERE ("profiles"."role" = 'owner'::"text"))));



CREATE POLICY "admins update profiles" ON "public"."profiles" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users"
  WHERE ("admin_users"."user_id" = "auth"."uid"())))) WITH CHECK (true);



CREATE POLICY "allow payment creation" ON "public"."contract_payments" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "allow profiles read for payments" ON "public"."profiles" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "allow users to insert contract activity" ON "public"."contract_activity" FOR INSERT TO "authenticated" WITH CHECK (true);



ALTER TABLE "public"."app_admins" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "audit_insert_org_scoped" ON "public"."audit_logs" FOR INSERT TO "authenticated" WITH CHECK (("public"."is_platform_admin"() OR (("org_id" IS NOT NULL) AND ("org_id" = "public"."current_org_id"()))));



ALTER TABLE "public"."audit_logs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "audit_select_admins" ON "public"."audit_logs" FOR SELECT USING ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'viewer'::"text", 'super_admin'::"text"]))));



CREATE POLICY "audit_select_org_privileged" ON "public"."audit_logs" FOR SELECT TO "authenticated" USING (("public"."is_platform_admin"() OR (("org_id" IS NOT NULL) AND ("org_id" = "public"."current_org_id"()) AND ("public"."current_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'manager'::"text"])))));



CREATE POLICY "clients_update_contract_if_not_awarded" ON "public"."contracts" FOR UPDATE USING ((("auth"."uid"() IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
   FROM "public"."service_requests" "sr"
  WHERE (("sr"."id" = "contracts"."source_request_id") AND ("sr"."awarded" = true))))))) WITH CHECK ((NOT (EXISTS ( SELECT 1
   FROM "public"."service_requests" "sr"
  WHERE (("sr"."id" = "contracts"."source_request_id") AND ("sr"."awarded" = true))))));



ALTER TABLE "public"."contact_submissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_activity" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_completion_documents" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_completion_submissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_deliverables" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_expense_submissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_milestones" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_opportunities" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_payments" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_updates" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contract_vendors" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."contracts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "contracts_insert_admins" ON "public"."contracts" FOR INSERT WITH CHECK ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"]))));



CREATE POLICY "contracts_select_same_org" ON "public"."contracts" FOR SELECT USING (("org_id" = "public"."my_org_id"()));



CREATE POLICY "contracts_update_admins" ON "public"."contracts" FOR UPDATE USING ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"])))) WITH CHECK ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"]))));



ALTER TABLE "public"."deals" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "global admins can read any requests" ON "public"."membership_requests" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"()))));



CREATE POLICY "global admins can update any profile" ON "public"."profiles" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))) WITH CHECK (true);



CREATE POLICY "global admins can update any request" ON "public"."membership_requests" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))) WITH CHECK (true);



CREATE POLICY "global admins full access on service_request_events" ON "public"."service_request_events" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "au"
  WHERE ("au"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "au"
  WHERE ("au"."user_id" = "auth"."uid"()))));



ALTER TABLE "public"."gov_submissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."invitations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "invitations_insert_by_org" ON "public"."invitations" FOR INSERT TO "authenticated" WITH CHECK ((("org_id" = ( SELECT "profiles"."org_id"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"()))) AND (( SELECT "profiles"."role"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"())) = ANY (ARRAY['owner'::"text", 'admin'::"text", 'manager'::"text"]))));



CREATE POLICY "invitations_select_by_org" ON "public"."invitations" FOR SELECT TO "authenticated" USING (("org_id" = ( SELECT "profiles"."org_id"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"()))));



CREATE POLICY "invitations_update_by_org" ON "public"."invitations" FOR UPDATE TO "authenticated" USING ((("org_id" = ( SELECT "profiles"."org_id"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"()))) AND (( SELECT "profiles"."role"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"())) = ANY (ARRAY['owner'::"text", 'admin'::"text", 'manager'::"text"])))) WITH CHECK (("org_id" = ( SELECT "profiles"."org_id"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"()))));



ALTER TABLE "public"."membership_requests" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "no delete completion docs" ON "public"."contract_completion_documents" FOR DELETE TO "authenticated" USING (false);



CREATE POLICY "org admins can attach user to their org" ON "public"."profiles" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "me"
  WHERE (("me"."id" = "auth"."uid"()) AND ("me"."org_id" = "profiles"."org_id") AND ("me"."role" = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"])))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."profiles" "me"
  WHERE (("me"."id" = "auth"."uid"()) AND ("me"."org_id" = "profiles"."org_id")))));



CREATE POLICY "org admins can delete own service request events" ON "public"."service_request_events" FOR DELETE USING (("org_id" IN ( SELECT "p"."org_id"
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."role" = 'super_admin'::"text")))));



CREATE POLICY "org admins can insert service request events" ON "public"."service_request_events" FOR INSERT WITH CHECK (("org_id" IN ( SELECT "p"."org_id"
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."role" = ANY (ARRAY['admin'::"text", 'owner'::"text", 'manager'::"text", 'super_admin'::"text"]))))));



CREATE POLICY "org admins can read requests in their org" ON "public"."membership_requests" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "membership_requests"."org_id") AND ("p"."role" = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"]))))));



CREATE POLICY "org admins can update own service request events" ON "public"."service_request_events" FOR UPDATE USING (("org_id" IN ( SELECT "p"."org_id"
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."role" = ANY (ARRAY['admin'::"text", 'owner'::"text", 'manager'::"text", 'super_admin'::"text"])))))) WITH CHECK (("org_id" IN ( SELECT "p"."org_id"
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."role" = ANY (ARRAY['admin'::"text", 'owner'::"text", 'manager'::"text", 'super_admin'::"text"]))))));



CREATE POLICY "org admins can update requests" ON "public"."membership_requests" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "membership_requests"."org_id") AND ("p"."role" = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"])))))) WITH CHECK (true);



CREATE POLICY "org members can read own service request events" ON "public"."service_request_events" FOR SELECT USING (("org_id" IN ( SELECT "p"."org_id"
   FROM "public"."profiles" "p"
  WHERE ("p"."id" = "auth"."uid"()))));



CREATE POLICY "org users can insert deliverables" ON "public"."contract_deliverables" FOR INSERT TO "authenticated" WITH CHECK (("contract_id" IN ( SELECT "contracts"."id"
   FROM "public"."contracts")));



CREATE POLICY "org_select_same_org" ON "public"."organizations" FOR SELECT TO "authenticated" USING (("id" IN ( SELECT "profiles"."org_id"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"()))));



CREATE POLICY "org_update_admin_only" ON "public"."organizations" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "organizations"."id") AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'super_admin'::"text"])))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."profiles"
  WHERE (("profiles"."id" = "auth"."uid"()) AND ("profiles"."org_id" = "organizations"."id") AND ("profiles"."role" = ANY (ARRAY['admin'::"text", 'super_admin'::"text"]))))));



ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."orgs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "orgs_select_member" ON "public"."orgs" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "orgs"."id")))));



CREATE POLICY "owners and admins view requests" ON "public"."membership_requests" FOR SELECT TO "authenticated" USING (((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "membership_requests"."org_id")))) OR (EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))));



CREATE POLICY "owners and global admins approve membership requests" ON "public"."membership_requests" FOR UPDATE TO "authenticated" USING (((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "membership_requests"."org_id") AND ("p"."role" = 'owner'::"text")))) OR (EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))));



CREATE POLICY "owners and global admins approve requests" ON "public"."membership_requests" FOR UPDATE TO "authenticated" USING (((EXISTS ( SELECT 1
   FROM "public"."profiles" "p"
  WHERE (("p"."id" = "auth"."uid"()) AND ("p"."org_id" = "membership_requests"."org_id") AND ("p"."role" = 'owner'::"text")))) OR (EXISTS ( SELECT 1
   FROM "public"."admin_users" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))));



CREATE POLICY "owners_can_update_org_membership_requests" ON "public"."membership_requests" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "me"
  WHERE (("me"."id" = "auth"."uid"()) AND ("me"."role" = 'owner'::"text") AND ("me"."org_id" = "membership_requests"."org_id")))));



CREATE POLICY "owners_can_view_org_membership_requests" ON "public"."membership_requests" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."profiles" "me"
  WHERE (("me"."id" = "auth"."uid"()) AND ("me"."role" = 'owner'::"text") AND ("me"."org_id" = "membership_requests"."org_id")))));



ALTER TABLE "public"."platform_admins" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "platform_admins_self_check" ON "public"."platform_admins" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles_insert_self" ON "public"."profiles" FOR INSERT TO "authenticated" WITH CHECK (("id" = "auth"."uid"()));



CREATE POLICY "profiles_update_self" ON "public"."profiles" FOR UPDATE TO "authenticated" USING (("id" = "auth"."uid"())) WITH CHECK (("id" = "auth"."uid"()));



ALTER TABLE "public"."realestate_submissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."reports" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "reports_insert_admins" ON "public"."reports" FOR INSERT WITH CHECK ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"]))));



CREATE POLICY "reports_select_same_org" ON "public"."reports" FOR SELECT USING (("org_id" = "public"."my_org_id"()));



CREATE POLICY "reports_update_admins" ON "public"."reports" FOR UPDATE USING ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"])))) WITH CHECK ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"]))));



CREATE POLICY "requests_insert_officer" ON "public"."service_requests" FOR INSERT WITH CHECK ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'client'::"text", 'super_admin'::"text"]))));



CREATE POLICY "requests_select_same_org" ON "public"."service_requests" FOR SELECT USING (("org_id" = "public"."my_org_id"()));



CREATE POLICY "requests_update_admins" ON "public"."service_requests" FOR UPDATE USING ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"])))) WITH CHECK ((("org_id" = "public"."my_org_id"()) AND ("public"."my_role"() = ANY (ARRAY['owner'::"text", 'admin'::"text", 'super_admin'::"text"]))));



CREATE POLICY "select_own_rows" ON "public"."service_requests" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."seller_leads" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."service_request_activity" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."service_request_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."service_requests" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "sr_update_admin_only" ON "public"."service_requests" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "au"
  WHERE ("au"."user_id" = "auth"."uid"())))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "au"
  WHERE ("au"."user_id" = "auth"."uid"()))));



CREATE POLICY "sra_insert_admin_only" ON "public"."service_request_activity" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."admin_users" "au"
  WHERE ("au"."user_id" = "auth"."uid"()))));



CREATE POLICY "sra_select_all_auth" ON "public"."service_request_activity" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "users can insert deliverables" ON "public"."contract_deliverables" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "users can insert own requests" ON "public"."service_requests" FOR INSERT TO "authenticated" WITH CHECK (("submitted_by" = "auth"."uid"()));



CREATE POLICY "users can read own requests" ON "public"."service_requests" FOR SELECT TO "authenticated" USING ((("submitted_by" = "auth"."uid"()) OR (EXISTS ( SELECT 1
   FROM "public"."app_admins" "a"
  WHERE ("a"."user_id" = "auth"."uid"())))));



CREATE POLICY "users can see organization names" ON "public"."organizations" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "users can update their own profile" ON "public"."profiles" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "id")) WITH CHECK (("auth"."uid"() = "id"));



CREATE POLICY "users can view completion documents" ON "public"."contract_completion_documents" FOR SELECT TO "authenticated" USING (("uploaded_by" = "auth"."uid"()));



CREATE POLICY "users can view deliverables" ON "public"."contract_deliverables" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "users read own profile" ON "public"."profiles" FOR SELECT TO "authenticated" USING (("id" = "auth"."uid"()));



CREATE POLICY "users update own profile" ON "public"."profiles" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "id"));



CREATE POLICY "users_can_create_own_membership_requests" ON "public"."membership_requests" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "users_can_view_own_membership_requests" ON "public"."membership_requests" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "vendors can read assigned contracts" ON "public"."contracts" FOR SELECT TO "authenticated" USING (("vendor_id" = "auth"."uid"()));



CREATE POLICY "vendors can submit completion" ON "public"."contract_completion_submissions" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_completion_submissions"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors can upload completion documents" ON "public"."contract_completion_documents" FOR INSERT TO "authenticated" WITH CHECK (("uploaded_by" = "auth"."uid"()));



CREATE POLICY "vendors insert activity for their contracts" ON "public"."contract_activity" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_activity"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors read completion submissions" ON "public"."contract_completion_submissions" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_completion_submissions"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors read deliverables" ON "public"."contract_deliverables" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_deliverables"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors read own submissions" ON "public"."contract_completion_submissions" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."contract_vendors"
  WHERE (("contract_vendors"."contract_id" = "contract_completion_submissions"."contract_id") AND ("contract_vendors"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors read their contract activity" ON "public"."contract_activity" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_activity"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors see own payments admins see all" ON "public"."contract_payments" FOR SELECT TO "authenticated" USING ((("vendor_id" = "auth"."uid"()) OR ("auth"."uid"() IN ( SELECT "profiles"."id"
   FROM "public"."profiles"
  WHERE ("profiles"."role" = 'owner'::"text")))));



CREATE POLICY "vendors submit completion" ON "public"."contract_completion_submissions" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_completion_submissions"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));



CREATE POLICY "vendors upload deliverables" ON "public"."contract_deliverables" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."contracts"
  WHERE (("contracts"."id" = "contract_deliverables"."contract_id") AND ("contracts"."vendor_id" = "auth"."uid"())))));





ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";






GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";

























































































































































GRANT ALL ON FUNCTION "public"."activate_contract_when_vendor_assigned"() TO "anon";
GRANT ALL ON FUNCTION "public"."activate_contract_when_vendor_assigned"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."activate_contract_when_vendor_assigned"() TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_contract_changes"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_contract_changes"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_contract_changes"() TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_logs_immutable_guard"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_logs_immutable_guard"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_logs_immutable_guard"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."current_org_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_org_id"() TO "anon";
GRANT ALL ON FUNCTION "public"."current_org_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_org_id"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."current_role"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_role"() TO "anon";
GRANT ALL ON FUNCTION "public"."current_role"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_role"() TO "service_role";



GRANT ALL ON FUNCTION "public"."custom_access_token_hook"("event" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."custom_access_token_hook"("event" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."custom_access_token_hook"("event" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."generate_tracking_id"("prefix" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."generate_tracking_id"("prefix" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."generate_tracking_id"("prefix" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."is_platform_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_platform_admin"() TO "anon";
GRANT ALL ON FUNCTION "public"."is_platform_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_platform_admin"() TO "service_role";



GRANT ALL ON FUNCTION "public"."is_service_role"() TO "anon";
GRANT ALL ON FUNCTION "public"."is_service_role"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_service_role"() TO "service_role";



GRANT ALL ON FUNCTION "public"."mark_contract_paid"() TO "anon";
GRANT ALL ON FUNCTION "public"."mark_contract_paid"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."mark_contract_paid"() TO "service_role";



GRANT ALL ON FUNCTION "public"."my_org_id"() TO "anon";
GRANT ALL ON FUNCTION "public"."my_org_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."my_org_id"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."my_profile_context"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."my_profile_context"() TO "anon";
GRANT ALL ON FUNCTION "public"."my_profile_context"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."my_profile_context"() TO "service_role";



GRANT ALL ON FUNCTION "public"."my_role"() TO "anon";
GRANT ALL ON FUNCTION "public"."my_role"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."my_role"() TO "service_role";



GRANT ALL ON FUNCTION "public"."prevent_locked_report_changes"() TO "anon";
GRANT ALL ON FUNCTION "public"."prevent_locked_report_changes"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."prevent_locked_report_changes"() TO "service_role";



GRANT ALL ON FUNCTION "public"."report_checksum_sha256"("payload" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."report_checksum_sha256"("payload" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."report_checksum_sha256"("payload" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_tracking_id"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_tracking_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_tracking_id"() TO "service_role";



GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."sync_company_from_org"() TO "anon";
GRANT ALL ON FUNCTION "public"."sync_company_from_org"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_company_from_org"() TO "service_role";



GRANT ALL ON FUNCTION "public"."sync_profile_company_from_org"() TO "anon";
GRANT ALL ON FUNCTION "public"."sync_profile_company_from_org"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_profile_company_from_org"() TO "service_role";



GRANT ALL ON FUNCTION "public"."sync_profiles_when_org_name_changes"() TO "anon";
GRANT ALL ON FUNCTION "public"."sync_profiles_when_org_name_changes"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_profiles_when_org_name_changes"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_contract_on_submission"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_contract_on_submission"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_contract_on_submission"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_contract_status_on_approval"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_contract_status_on_approval"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_contract_status_on_approval"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_contract_status_on_submission"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_contract_status_on_submission"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_contract_status_on_submission"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_last_updated"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_last_updated"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_last_updated"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "service_role";


















GRANT ALL ON TABLE "public"."admin_users" TO "anon";
GRANT ALL ON TABLE "public"."admin_users" TO "authenticated";
GRANT ALL ON TABLE "public"."admin_users" TO "service_role";



GRANT ALL ON TABLE "public"."app_admins" TO "anon";
GRANT ALL ON TABLE "public"."app_admins" TO "authenticated";
GRANT ALL ON TABLE "public"."app_admins" TO "service_role";



GRANT ALL ON TABLE "public"."audit_logs" TO "anon";
GRANT ALL ON TABLE "public"."audit_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."audit_logs" TO "service_role";



GRANT ALL ON TABLE "public"."contact_submissions" TO "anon";
GRANT ALL ON TABLE "public"."contact_submissions" TO "authenticated";
GRANT ALL ON TABLE "public"."contact_submissions" TO "service_role";



GRANT ALL ON TABLE "public"."contract_activity" TO "anon";
GRANT ALL ON TABLE "public"."contract_activity" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_activity" TO "service_role";



GRANT ALL ON TABLE "public"."contract_completion_documents" TO "anon";
GRANT ALL ON TABLE "public"."contract_completion_documents" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_completion_documents" TO "service_role";



GRANT ALL ON TABLE "public"."contract_completion_submissions" TO "anon";
GRANT ALL ON TABLE "public"."contract_completion_submissions" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_completion_submissions" TO "service_role";



GRANT ALL ON TABLE "public"."contract_deliverables" TO "anon";
GRANT ALL ON TABLE "public"."contract_deliverables" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_deliverables" TO "service_role";



GRANT ALL ON TABLE "public"."contract_expense_submissions" TO "anon";
GRANT ALL ON TABLE "public"."contract_expense_submissions" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_expense_submissions" TO "service_role";



GRANT ALL ON TABLE "public"."contract_milestones" TO "anon";
GRANT ALL ON TABLE "public"."contract_milestones" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_milestones" TO "service_role";



GRANT ALL ON TABLE "public"."contract_opportunities" TO "anon";
GRANT ALL ON TABLE "public"."contract_opportunities" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_opportunities" TO "service_role";



GRANT ALL ON TABLE "public"."contract_payments" TO "anon";
GRANT ALL ON TABLE "public"."contract_payments" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_payments" TO "service_role";



GRANT ALL ON TABLE "public"."contract_updates" TO "anon";
GRANT ALL ON TABLE "public"."contract_updates" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_updates" TO "service_role";



GRANT ALL ON TABLE "public"."contract_vendors" TO "anon";
GRANT ALL ON TABLE "public"."contract_vendors" TO "authenticated";
GRANT ALL ON TABLE "public"."contract_vendors" TO "service_role";



GRANT ALL ON TABLE "public"."contracts" TO "anon";
GRANT ALL ON TABLE "public"."contracts" TO "authenticated";
GRANT ALL ON TABLE "public"."contracts" TO "service_role";



GRANT ALL ON TABLE "public"."deals" TO "anon";
GRANT ALL ON TABLE "public"."deals" TO "authenticated";
GRANT ALL ON TABLE "public"."deals" TO "service_role";



GRANT ALL ON TABLE "public"."gov_submissions" TO "anon";
GRANT ALL ON TABLE "public"."gov_submissions" TO "authenticated";
GRANT ALL ON TABLE "public"."gov_submissions" TO "service_role";



GRANT ALL ON TABLE "public"."invitations" TO "anon";
GRANT ALL ON TABLE "public"."invitations" TO "authenticated";
GRANT ALL ON TABLE "public"."invitations" TO "service_role";



GRANT ALL ON TABLE "public"."membership_requests" TO "anon";
GRANT ALL ON TABLE "public"."membership_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."membership_requests" TO "service_role";



GRANT ALL ON TABLE "public"."organizations" TO "anon";
GRANT ALL ON TABLE "public"."organizations" TO "authenticated";
GRANT ALL ON TABLE "public"."organizations" TO "service_role";



GRANT ALL ON TABLE "public"."orgs" TO "anon";
GRANT ALL ON TABLE "public"."orgs" TO "authenticated";
GRANT ALL ON TABLE "public"."orgs" TO "service_role";



GRANT ALL ON TABLE "public"."platform_admins" TO "anon";
GRANT ALL ON TABLE "public"."platform_admins" TO "authenticated";
GRANT ALL ON TABLE "public"."platform_admins" TO "service_role";



GRANT ALL ON TABLE "public"."profiles" TO "anon";
GRANT ALL ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";



GRANT ALL ON TABLE "public"."realestate_submissions" TO "anon";
GRANT ALL ON TABLE "public"."realestate_submissions" TO "authenticated";
GRANT ALL ON TABLE "public"."realestate_submissions" TO "service_role";



GRANT ALL ON TABLE "public"."reports" TO "anon";
GRANT ALL ON TABLE "public"."reports" TO "authenticated";
GRANT ALL ON TABLE "public"."reports" TO "service_role";



GRANT ALL ON TABLE "public"."seller_leads" TO "anon";
GRANT ALL ON TABLE "public"."seller_leads" TO "authenticated";
GRANT ALL ON TABLE "public"."seller_leads" TO "service_role";



GRANT ALL ON TABLE "public"."service_request_activity" TO "anon";
GRANT ALL ON TABLE "public"."service_request_activity" TO "authenticated";
GRANT ALL ON TABLE "public"."service_request_activity" TO "service_role";



GRANT ALL ON TABLE "public"."service_request_events" TO "anon";
GRANT ALL ON TABLE "public"."service_request_events" TO "authenticated";
GRANT ALL ON TABLE "public"."service_request_events" TO "service_role";



GRANT ALL ON TABLE "public"."service_requests" TO "anon";
GRANT ALL ON TABLE "public"."service_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."service_requests" TO "service_role";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";































