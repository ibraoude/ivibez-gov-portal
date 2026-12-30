export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.1"
  }
  public: {
    Tables: {
      admin_users: {
        Row: {
          added_at: string | null
          org_id: string | null
          role: string | null
          user_id: string
        }
        Insert: {
          added_at?: string | null
          org_id?: string | null
          role?: string | null
          user_id: string
        }
        Update: {
          added_at?: string | null
          org_id?: string | null
          role?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_users_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      app_admins: {
        Row: {
          created_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          user_id?: string
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          action: string
          changed_at: string | null
          changed_by: string | null
          client_id: string | null
          created_at: string
          entity_id: string | null
          entity_type: string | null
          id: string
          metadata: Json
          new_data: Json | null
          old_data: Json | null
          org_id: string | null
          record_id: string
          table_name: string
          user_id: string | null
        }
        Insert: {
          action: string
          changed_at?: string | null
          changed_by?: string | null
          client_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          metadata?: Json
          new_data?: Json | null
          old_data?: Json | null
          org_id?: string | null
          record_id: string
          table_name: string
          user_id?: string | null
        }
        Update: {
          action?: string
          changed_at?: string | null
          changed_by?: string | null
          client_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          metadata?: Json
          new_data?: Json | null
          old_data?: Json | null
          org_id?: string | null
          record_id?: string
          table_name?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      // 0039 client system (hand-added; regenerate types after applying
      // 0039 in Supabase). Client company profile is optional; members
      // carry scoped roles principal/team_lead/team_member/billing/viewer.
      client_companies: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          archived_at: string | null
          billing_address: string | null
          billing_email: string | null
          billing_name: string | null
          cage_code: string | null
          city: string | null
          country: string | null
          created_at: string
          created_by: string | null
          crm_contact_id: string | null
          dba: string | null
          email: string | null
          entity_type: string | null
          id: string
          industry: string | null
          legal_name: string | null
          logo_url: string | null
          name: string
          org_id: string | null
          phone: string | null
          postal_code: string | null
          principal_profile_id: string | null
          state: string | null
          status: string
          uei: string | null
          updated_at: string
          website: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          archived_at?: string | null
          billing_address?: string | null
          billing_email?: string | null
          billing_name?: string | null
          cage_code?: string | null
          city?: string | null
          country?: string | null
          created_at?: string
          created_by?: string | null
          crm_contact_id?: string | null
          dba?: string | null
          email?: string | null
          entity_type?: string | null
          id?: string
          industry?: string | null
          legal_name?: string | null
          logo_url?: string | null
          name: string
          org_id?: string | null
          phone?: string | null
          postal_code?: string | null
          principal_profile_id?: string | null
          state?: string | null
          status?: string
          uei?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          archived_at?: string | null
          billing_address?: string | null
          billing_email?: string | null
          billing_name?: string | null
          cage_code?: string | null
          city?: string | null
          country?: string | null
          created_at?: string
          created_by?: string | null
          crm_contact_id?: string | null
          dba?: string | null
          email?: string | null
          entity_type?: string | null
          id?: string
          industry?: string | null
          legal_name?: string | null
          logo_url?: string | null
          name?: string
          org_id?: string | null
          phone?: string | null
          postal_code?: string | null
          principal_profile_id?: string | null
          state?: string | null
          status?: string
          uei?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      client_company_members: {
        Row: {
          client_company_id: string
          created_at: string
          display_name: string | null
          email: string
          id: string
          invitation_id: string | null
          invited_by: string | null
          joined_at: string | null
          org_id: string | null
          profile_id: string | null
          removed_at: string | null
          removed_by: string | null
          status: string
          team_role: string
          updated_at: string
        }
        Insert: {
          client_company_id: string
          created_at?: string
          display_name?: string | null
          email: string
          id?: string
          invitation_id?: string | null
          invited_by?: string | null
          joined_at?: string | null
          org_id?: string | null
          profile_id?: string | null
          removed_at?: string | null
          removed_by?: string | null
          status?: string
          team_role?: string
          updated_at?: string
        }
        Update: {
          client_company_id?: string
          created_at?: string
          display_name?: string | null
          email?: string
          id?: string
          invitation_id?: string | null
          invited_by?: string | null
          joined_at?: string | null
          org_id?: string | null
          profile_id?: string | null
          removed_at?: string | null
          removed_by?: string | null
          status?: string
          team_role?: string
          updated_at?: string
        }
        Relationships: []
      }
      contact_submissions: {
        Row: {
          created_at: string | null
          email: string
          first_name: string | null
          id: string
          last_name: string | null
          message: string | null
          page_url: string | null
          phone: string | null
          referrer: string | null
          service_interest: string | null
          submission_id: string | null
          user_agent: string | null
        }
        Insert: {
          created_at?: string | null
          email: string
          first_name?: string | null
          id?: string
          last_name?: string | null
          message?: string | null
          page_url?: string | null
          phone?: string | null
          referrer?: string | null
          service_interest?: string | null
          submission_id?: string | null
          user_agent?: string | null
        }
        Update: {
          created_at?: string | null
          email?: string
          first_name?: string | null
          id?: string
          last_name?: string | null
          message?: string | null
          page_url?: string | null
          phone?: string | null
          referrer?: string | null
          service_interest?: string | null
          submission_id?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      contract_activity: {
        Row: {
          activity_type: string
          actor_email: string | null
          actor_id: string | null
          contract_id: string
          created_at: string
          details: string | null
          id: string
          metadata: Json | null
          note: string | null
        }
        Insert: {
          activity_type: string
          actor_email?: string | null
          actor_id?: string | null
          contract_id: string
          created_at?: string
          details?: string | null
          id?: string
          metadata?: Json | null
          note?: string | null
        }
        Update: {
          activity_type?: string
          actor_email?: string | null
          actor_id?: string | null
          contract_id?: string
          created_at?: string
          details?: string | null
          id?: string
          metadata?: Json | null
          note?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contract_activity_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_activity_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_completion_documents: {
        Row: {
          contract_id: string
          created_at: string
          document_type: string
          file_name: string
          file_path: string
          file_url: string | null
          id: string
          submission_id: string | null
          uploaded_by: string
        }
        Insert: {
          contract_id: string
          created_at?: string
          document_type: string
          file_name: string
          file_path: string
          file_url?: string | null
          id?: string
          submission_id?: string | null
          uploaded_by: string
        }
        Update: {
          contract_id?: string
          created_at?: string
          document_type?: string
          file_name?: string
          file_path?: string
          file_url?: string | null
          id?: string
          submission_id?: string | null
          uploaded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "contract_completion_documents_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_completion_documents_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "contract_completion_submissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_completion_documents_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_completion_submissions: {
        Row: {
          admin_review_notes: string | null
          completion_notes: string | null
          contract_id: string
          created_at: string
          end_date: string | null
          id: string
          materials_used: string | null
          owner_approved_at: string | null
          owner_approved_by: string | null
          owner_review_notes: string | null
          parent_submission_id: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          revision_number: number | null
          start_date: string | null
          status: string
          submitted_at: string
          submitted_by: string
          total_hours: number | null
          updated_at: string
          work_summary: string | null
        }
        Insert: {
          admin_review_notes?: string | null
          completion_notes?: string | null
          contract_id: string
          created_at?: string
          end_date?: string | null
          id?: string
          materials_used?: string | null
          owner_approved_at?: string | null
          owner_approved_by?: string | null
          owner_review_notes?: string | null
          parent_submission_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          revision_number?: number | null
          start_date?: string | null
          status?: string
          submitted_at?: string
          submitted_by: string
          total_hours?: number | null
          updated_at?: string
          work_summary?: string | null
        }
        Update: {
          admin_review_notes?: string | null
          completion_notes?: string | null
          contract_id?: string
          created_at?: string
          end_date?: string | null
          id?: string
          materials_used?: string | null
          owner_approved_at?: string | null
          owner_approved_by?: string | null
          owner_review_notes?: string | null
          parent_submission_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          revision_number?: number | null
          start_date?: string | null
          status?: string
          submitted_at?: string
          submitted_by?: string
          total_hours?: number | null
          updated_at?: string
          work_summary?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contract_completion_submissions_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_completion_submissions_owner_approved_by_fkey"
            columns: ["owner_approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_completion_submissions_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_completion_submissions_submitted_by_fkey"
            columns: ["submitted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_deliverables: {
        Row: {
          contract_id: string | null
          created_at: string | null
          description: string | null
          file_path: string | null
          id: string
          uploaded_by: string | null
        }
        Insert: {
          contract_id?: string | null
          created_at?: string | null
          description?: string | null
          file_path?: string | null
          id?: string
          uploaded_by?: string | null
        }
        Update: {
          contract_id?: string | null
          created_at?: string | null
          description?: string | null
          file_path?: string | null
          id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contract_deliverables_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_expense_submissions: {
        Row: {
          amount: number | null
          contract_id: string | null
          description: string | null
          id: string
          paid: boolean | null
          paid_at: string | null
          paid_by: string | null
          receipt_file: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string | null
          submitted_at: string | null
          vendor_id: string | null
        }
        Insert: {
          amount?: number | null
          contract_id?: string | null
          description?: string | null
          id?: string
          paid?: boolean | null
          paid_at?: string | null
          paid_by?: string | null
          receipt_file?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string | null
          submitted_at?: string | null
          vendor_id?: string | null
        }
        Update: {
          amount?: number | null
          contract_id?: string | null
          description?: string | null
          id?: string
          paid?: boolean | null
          paid_at?: string | null
          paid_by?: string | null
          receipt_file?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string | null
          submitted_at?: string | null
          vendor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contract_expense_submissions_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_expense_submissions_paid_by_fkey"
            columns: ["paid_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_expense_submissions_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_expense_submissions_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_milestones: {
        Row: {
          completed: boolean | null
          completed_at: string | null
          id: string
          request_id: string | null
          title: string
        }
        Insert: {
          completed?: boolean | null
          completed_at?: string | null
          id?: string
          request_id?: string | null
          title: string
        }
        Update: {
          completed?: boolean | null
          completed_at?: string | null
          id?: string
          request_id?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "contract_milestones_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_opportunities: {
        Row: {
          agency: string | null
          created_at: string | null
          deadline: string | null
          estimated_value: number | null
          id: string
          naics: string | null
          notes: string | null
          proposal_path: string | null
          stage: string | null
          title: string
          user_id: string | null
        }
        Insert: {
          agency?: string | null
          created_at?: string | null
          deadline?: string | null
          estimated_value?: number | null
          id?: string
          naics?: string | null
          notes?: string | null
          proposal_path?: string | null
          stage?: string | null
          title: string
          user_id?: string | null
        }
        Update: {
          agency?: string | null
          created_at?: string | null
          deadline?: string | null
          estimated_value?: number | null
          id?: string
          naics?: string | null
          notes?: string | null
          proposal_path?: string | null
          stage?: string | null
          title?: string
          user_id?: string | null
        }
        Relationships: []
      }
      contract_payments: {
        Row: {
          amount: number | null
          contract_id: string | null
          created_at: string
          id: string
          paid_at: string | null
          paid_by: string | null
          payment_method: string | null
          payment_status: string
          submission_id: string | null
          vendor_id: string
        }
        Insert: {
          amount?: number | null
          contract_id?: string | null
          created_at?: string
          id?: string
          paid_at?: string | null
          paid_by?: string | null
          payment_method?: string | null
          payment_status?: string
          submission_id?: string | null
          vendor_id: string
        }
        Update: {
          amount?: number | null
          contract_id?: string | null
          created_at?: string
          id?: string
          paid_at?: string | null
          paid_by?: string | null
          payment_method?: string | null
          payment_status?: string
          submission_id?: string | null
          vendor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "contract_payments_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: true
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_payments_paid_by_fkey"
            columns: ["paid_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_payments_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "contract_expense_submissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_payments_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_updates: {
        Row: {
          created_at: string | null
          created_by: string | null
          id: string
          request_id: string | null
          update_text: string
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          id?: string
          request_id?: string | null
          update_text: string
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          id?: string
          request_id?: string | null
          update_text?: string
        }
        Relationships: [
          {
            foreignKeyName: "contract_updates_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_vendors: {
        Row: {
          assigned_at: string | null
          assignment_status: string | null
          contract_id: string | null
          id: string
          role: string | null
          vendor_id: string | null
        }
        Insert: {
          assigned_at?: string | null
          assignment_status?: string | null
          contract_id?: string | null
          id?: string
          role?: string | null
          vendor_id?: string | null
        }
        Update: {
          assigned_at?: string | null
          assignment_status?: string | null
          contract_id?: string | null
          id?: string
          role?: string | null
          vendor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contract_vendors_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_vendors_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      contracts: {
        Row: {
          admin_reviewed_at: string | null
          admin_reviewed_by: string | null
          admin_status: string | null
          approved_by: string | null
          approved_for_payment: boolean
          awarded_at: string | null
          awarded_by: string | null
          client_company_id: string | null
          client_id: string | null
          client_user_id: string | null
          completion_status: string | null
          contract_description: string | null
          contract_number: string
          created_at: string | null
          deliverables_submitted: boolean | null
          description: string | null
          final_amount: number | null
          gov_type: string | null
          id: string
          last_updated: string
          org_id: string | null
          owner_approved_at: string | null
          owner_approved_by: string | null
          owner_id: string | null
          paid_at: string | null
          paid_by: string | null
          payment_status: string | null
          period_end: string | null
          period_of_performance: string | null
          period_start: string | null
          progress_percentage: number | null
          reviewed_at: string | null
          service_request_id: string | null
          source_request_id: string | null
          source_type: string
          status: string | null
          submitted_at: string | null
          title: string | null
          tracking_id: string
          updated_at: string | null
          vendor_id: string | null
          contractor_id: string | null
          entity_name: string | null
          entity_type: string | null
          location: string | null
          payment_terms: string | null
          source_crm_contact_id: string | null
          source_proposal_id: string | null
        }
        Insert: {
          admin_reviewed_at?: string | null
          admin_reviewed_by?: string | null
          admin_status?: string | null
          approved_by?: string | null
          approved_for_payment?: boolean
          awarded_at?: string | null
          awarded_by?: string | null
          client_company_id?: string | null
          client_id?: string | null
          client_user_id?: string | null
          completion_status?: string | null
          contract_description?: string | null
          contract_number?: string | null
          created_at?: string | null
          deliverables_submitted?: boolean | null
          description?: string | null
          final_amount?: number | null
          gov_type?: string | null
          id?: string
          last_updated?: string
          org_id?: string | null
          owner_approved_at?: string | null
          owner_approved_by?: string | null
          owner_id?: string | null
          paid_at?: string | null
          paid_by?: string | null
          payment_status?: string | null
          period_end?: string | null
          period_of_performance?: string | null
          period_start?: string | null
          progress_percentage?: number | null
          reviewed_at?: string | null
          service_request_id?: string | null
          source_request_id?: string | null
          source_type: string
          status?: string | null
          submitted_at?: string | null
          title?: string | null
          tracking_id: string
          updated_at?: string | null
          vendor_id?: string | null
          contractor_id?: string | null
          entity_name?: string | null
          entity_type?: string | null
          location?: string | null
          payment_terms?: string | null
          source_crm_contact_id?: string | null
          source_proposal_id?: string | null
        }
        Update: {
          admin_reviewed_at?: string | null
          admin_reviewed_by?: string | null
          admin_status?: string | null
          approved_by?: string | null
          approved_for_payment?: boolean
          awarded_at?: string | null
          awarded_by?: string | null
          client_company_id?: string | null
          client_id?: string | null
          client_user_id?: string | null
          completion_status?: string | null
          contract_description?: string | null
          contract_number?: string
          created_at?: string | null
          deliverables_submitted?: boolean | null
          description?: string | null
          final_amount?: number | null
          gov_type?: string | null
          id?: string
          last_updated?: string
          org_id?: string | null
          owner_approved_at?: string | null
          owner_approved_by?: string | null
          owner_id?: string | null
          paid_at?: string | null
          paid_by?: string | null
          payment_status?: string | null
          period_end?: string | null
          period_of_performance?: string | null
          period_start?: string | null
          progress_percentage?: number | null
          reviewed_at?: string | null
          service_request_id?: string | null
          source_request_id?: string | null
          source_type?: string
          status?: string | null
          submitted_at?: string | null
          title?: string | null
          tracking_id?: string
          updated_at?: string | null
          vendor_id?: string | null
          contractor_id?: string | null
          entity_name?: string | null
          entity_type?: string | null
          location?: string | null
          payment_terms?: string | null
          source_crm_contact_id?: string | null
          source_proposal_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contracts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contracts_service_request_id_fkey"
            columns: ["service_request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contracts_source_request_id_fkey"
            columns: ["source_request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contracts_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      deals: {
        Row: {
          arv: number | null
          created_at: string | null
          id: string
          property_name: string | null
          purchase_price: number | null
          rehab_cost: number | null
          user_id: string | null
        }
        Insert: {
          arv?: number | null
          created_at?: string | null
          id?: string
          property_name?: string | null
          purchase_price?: number | null
          rehab_cost?: number | null
          user_id?: string | null
        }
        Update: {
          arv?: number | null
          created_at?: string | null
          id?: string
          property_name?: string | null
          purchase_price?: number | null
          rehab_cost?: number | null
          user_id?: string | null
        }
        Relationships: []
      }
      gov_submissions: {
        Row: {
          created_at: string | null
          email: string | null
          first_name: string | null
          id: string
          last_name: string | null
          lead_type: string | null
          naics_code: string | null
          organization_name: string | null
          page_url: string | null
          phone: string | null
          preferred_contact_time: string | null
          project_scope: string | null
          referrer: string | null
          request_type: string | null
          role_other: string | null
          role_type: string | null
          status: string | null
          submission_id: string | null
          user_agent: string | null
        }
        Insert: {
          created_at?: string | null
          email?: string | null
          first_name?: string | null
          id?: string
          last_name?: string | null
          lead_type?: string | null
          naics_code?: string | null
          organization_name?: string | null
          page_url?: string | null
          phone?: string | null
          preferred_contact_time?: string | null
          project_scope?: string | null
          referrer?: string | null
          request_type?: string | null
          role_other?: string | null
          role_type?: string | null
          status?: string | null
          submission_id?: string | null
          user_agent?: string | null
        }
        Update: {
          created_at?: string | null
          email?: string | null
          first_name?: string | null
          id?: string
          last_name?: string | null
          lead_type?: string | null
          naics_code?: string | null
          organization_name?: string | null
          page_url?: string | null
          phone?: string | null
          preferred_contact_time?: string | null
          project_scope?: string | null
          referrer?: string | null
          request_type?: string | null
          role_other?: string | null
          role_type?: string | null
          status?: string | null
          submission_id?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      // 0039: invitations.org_id is nullable in DB for client-company
      // invites only; typed string here until types are regenerated so
      // existing org-invite code keeps compiling.
      invitations: {
        Row: {
          accepted_at: string | null
          client_company_id: string | null
          client_team_role: string | null
          created_at: string | null
          email: string
          expires_at: string | null
          id: string
          invitee_name: string | null
          invited_by: string
          last_email_status: string | null
          last_resent_at: string | null
          org_id: string
          resend_count: number
          revoked_at: string | null
          role: string
          token: string | null
        }
        Insert: {
          accepted_at?: string | null
          client_company_id?: string | null
          client_team_role?: string | null
          created_at?: string | null
          email: string
          expires_at?: string | null
          id?: string
          invitee_name?: string | null
          invited_by: string
          last_email_status?: string | null
          last_resent_at?: string | null
          org_id: string
          resend_count?: number
          revoked_at?: string | null
          role?: string
          token?: string | null
        }
        Update: {
          accepted_at?: string | null
          client_company_id?: string | null
          client_team_role?: string | null
          created_at?: string | null
          email?: string
          expires_at?: string | null
          id?: string
          invitee_name?: string | null
          invited_by?: string
          last_email_status?: string | null
          last_resent_at?: string | null
          org_id?: string
          resend_count?: number
          revoked_at?: string | null
          role?: string
          token?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invitations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      membership_requests: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          id: string
          org_id: string | null
          requested_at: string | null
          status: string | null
          user_id: string | null
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          id?: string
          org_id?: string | null
          requested_at?: string | null
          status?: string | null
          user_id?: string | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          id?: string
          org_id?: string | null
          requested_at?: string | null
          status?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "membership_requests_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          agency_type: string | null
          allow_self_registration: boolean | null
          city: string
          country: string
          created_at: string | null
          created_by: string
          email: string
          gov_domain: string | null
          id: string
          legal_name: string | null
          logo_url: string | null
          name: string
          normalized_name: string | null
          phone: string | null
          postal_code: string | null
          require_admin_approval: boolean | null
          state: string | null
          updated_at: string | null
          website: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          agency_type?: string | null
          allow_self_registration?: boolean | null
          city: string
          country: string
          created_at?: string | null
          created_by: string
          email: string
          gov_domain?: string | null
          id?: string
          legal_name?: string | null
          logo_url?: string | null
          name: string
          normalized_name?: string | null
          phone?: string | null
          postal_code?: string | null
          require_admin_approval?: boolean | null
          state?: string | null
          updated_at?: string | null
          website?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          agency_type?: string | null
          allow_self_registration?: boolean | null
          city?: string
          country?: string
          created_at?: string | null
          created_by?: string
          email?: string
          gov_domain?: string | null
          id?: string
          legal_name?: string | null
          logo_url?: string | null
          name?: string
          normalized_name?: string | null
          phone?: string | null
          postal_code?: string | null
          require_admin_approval?: boolean | null
          state?: string | null
          updated_at?: string | null
          website?: string | null
        }
        Relationships: []
      }
      orgs: {
        Row: {
          agency_type: string
          created_at: string
          created_by: string
          gov_domain: string
          id: string
          name: string
          verification_status: string
        }
        Insert: {
          agency_type: string
          created_at?: string
          created_by: string
          gov_domain: string
          id?: string
          name: string
          verification_status?: string
        }
        Update: {
          agency_type?: string
          created_at?: string
          created_by?: string
          gov_domain?: string
          id?: string
          name?: string
          verification_status?: string
        }
        Relationships: []
      }
      platform_admins: {
        Row: {
          created_at: string
          created_by: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          user_id?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          city: string | null
          company: string | null
          country: string | null
          country_code: string | null
          created_at: string | null
          email: string | null
          first_name: string | null
          full_name: string | null
          id: string
          last_name: string | null
          org_id: string | null
          phone: string | null
          postal_code: string | null
          role: string | null
          state: string | null
          updated_at: string | null
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          company?: string | null
          country?: string | null
          country_code?: string | null
          created_at?: string | null
          email?: string | null
          first_name?: string | null
          full_name?: string | null
          id: string
          last_name?: string | null
          org_id?: string | null
          phone?: string | null
          postal_code?: string | null
          role?: string | null
          state?: string | null
          updated_at?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          company?: string | null
          country?: string | null
          country_code?: string | null
          created_at?: string | null
          email?: string | null
          first_name?: string | null
          full_name?: string | null
          id?: string
          last_name?: string | null
          org_id?: string | null
          phone?: string | null
          postal_code?: string | null
          role?: string | null
          state?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      realestate_submissions: {
        Row: {
          created_at: string | null
          email: string | null
          first_name: string | null
          id: string
          last_name: string | null
          lead_type: string | null
          page_url: string | null
          phone: string | null
          preferred_contact_time: string | null
          project_scope: string | null
          referrer: string | null
          role_other: string | null
          role_type: string | null
          status: string | null
          submission_id: string | null
          user_agent: string | null
        }
        Insert: {
          created_at?: string | null
          email?: string | null
          first_name?: string | null
          id?: string
          last_name?: string | null
          lead_type?: string | null
          page_url?: string | null
          phone?: string | null
          preferred_contact_time?: string | null
          project_scope?: string | null
          referrer?: string | null
          role_other?: string | null
          role_type?: string | null
          status?: string | null
          submission_id?: string | null
          user_agent?: string | null
        }
        Update: {
          created_at?: string | null
          email?: string | null
          first_name?: string | null
          id?: string
          last_name?: string | null
          lead_type?: string | null
          page_url?: string | null
          phone?: string | null
          preferred_contact_time?: string | null
          project_scope?: string | null
          referrer?: string | null
          role_other?: string | null
          role_type?: string | null
          status?: string | null
          submission_id?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      reports: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          checksum: string | null
          client_id: string | null
          contract_count: number | null
          created_at: string | null
          generated_by: string | null
          id: string
          locked_at: string | null
          org_id: string | null
          report_type: string
          snapshot: Json
          status: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          checksum?: string | null
          client_id?: string | null
          contract_count?: number | null
          created_at?: string | null
          generated_by?: string | null
          id?: string
          locked_at?: string | null
          org_id?: string | null
          report_type: string
          snapshot: Json
          status?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          checksum?: string | null
          client_id?: string | null
          contract_count?: number | null
          created_at?: string | null
          generated_by?: string | null
          id?: string
          locked_at?: string | null
          org_id?: string | null
          report_type?: string
          snapshot?: Json
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "profiles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      seller_leads: {
        Row: {
          asking_price: number | null
          bathrooms: number | null
          bedrooms: number | null
          cell_phone: string | null
          city: string | null
          created_at: string | null
          deal_notes: string | null
          email: string | null
          estimated_arv: number | null
          estimated_profit: number | null
          estimated_repairs: number | null
          first_name: string | null
          foundation: string | null
          id: string
          insurance_amount: number | null
          last_name: string | null
          lead_score: number | null
          lead_source: string | null
          lot_sqft: number | null
          mechanical: string | null
          mortgage_payment: number | null
          motivation: string | null
          property_address: string | null
          property_api_payload: Json | null
          property_api_source: string | null
          property_sqft: number | null
          sell_timeline: string | null
          state: string | null
          structural: string | null
          suggested_offer: number | null
          tax_amount: number | null
          work_phone: string | null
          zip: string | null
        }
        Insert: {
          asking_price?: number | null
          bathrooms?: number | null
          bedrooms?: number | null
          cell_phone?: string | null
          city?: string | null
          created_at?: string | null
          deal_notes?: string | null
          email?: string | null
          estimated_arv?: number | null
          estimated_profit?: number | null
          estimated_repairs?: number | null
          first_name?: string | null
          foundation?: string | null
          id?: string
          insurance_amount?: number | null
          last_name?: string | null
          lead_score?: number | null
          lead_source?: string | null
          lot_sqft?: number | null
          mechanical?: string | null
          mortgage_payment?: number | null
          motivation?: string | null
          property_address?: string | null
          property_api_payload?: Json | null
          property_api_source?: string | null
          property_sqft?: number | null
          sell_timeline?: string | null
          state?: string | null
          structural?: string | null
          suggested_offer?: number | null
          tax_amount?: number | null
          work_phone?: string | null
          zip?: string | null
        }
        Update: {
          asking_price?: number | null
          bathrooms?: number | null
          bedrooms?: number | null
          cell_phone?: string | null
          city?: string | null
          created_at?: string | null
          deal_notes?: string | null
          email?: string | null
          estimated_arv?: number | null
          estimated_profit?: number | null
          estimated_repairs?: number | null
          first_name?: string | null
          foundation?: string | null
          id?: string
          insurance_amount?: number | null
          last_name?: string | null
          lead_score?: number | null
          lead_source?: string | null
          lot_sqft?: number | null
          mechanical?: string | null
          mortgage_payment?: number | null
          motivation?: string | null
          property_address?: string | null
          property_api_payload?: Json | null
          property_api_source?: string | null
          property_sqft?: number | null
          sell_timeline?: string | null
          state?: string | null
          structural?: string | null
          suggested_offer?: number | null
          tax_amount?: number | null
          work_phone?: string | null
          zip?: string | null
        }
        Relationships: []
      }
      service_request_activity: {
        Row: {
          actor_email: string | null
          created_at: string
          id: string
          note: string | null
          request_id: string
          stage: string
        }
        Insert: {
          actor_email?: string | null
          created_at?: string
          id?: string
          note?: string | null
          request_id: string
          stage: string
        }
        Update: {
          actor_email?: string | null
          created_at?: string
          id?: string
          note?: string | null
          request_id?: string
          stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_request_activity_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      service_request_events: {
        Row: {
          actor_email: string | null
          actor_id: string | null
          created_at: string
          id: string
          metadata: Json
          note: string | null
          org_id: string
          request_id: string
          stage: string
        }
        Insert: {
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          id?: string
          metadata?: Json
          note?: string | null
          org_id: string
          request_id: string
          stage: string
        }
        Update: {
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          id?: string
          metadata?: Json
          note?: string | null
          org_id?: string
          request_id?: string
          stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_request_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_request_events_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_request_events_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "service_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      service_requests: {
        Row: {
          admin_status: string | null
          awarded: boolean | null
          client_company_id: string | null
          client_id: string | null
          created_at: string
          description: string | null
          form_data: Json
          gov_type: string
          id: string
          org_id: string | null
          requester_email: string | null
          status: string
          submitted_by: string
          title: string | null
          tracking_id: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          admin_status?: string | null
          awarded?: boolean | null
          client_company_id?: string | null
          client_id?: string | null
          created_at?: string
          description?: string | null
          form_data?: Json
          gov_type: string
          id?: string
          org_id?: string | null
          requester_email?: string | null
          status?: string
          submitted_by: string
          title?: string | null
          tracking_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          admin_status?: string | null
          awarded?: boolean | null
          client_company_id?: string | null
          client_id?: string | null
          created_at?: string
          description?: string | null
          form_data?: Json
          gov_type?: string
          id?: string
          org_id?: string | null
          requester_email?: string | null
          status?: string
          submitted_by?: string
          title?: string | null
          tracking_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      // 0016 visibility views (hand-added; regenerate types after applying
      // 0016 in Supabase). contracts_visible carries every contracts column
      // (final_amount masked to null for member/auditor/viewer) and is
      // write-through via INSTEAD OF triggers, so Insert/Update mirror the
      // base table. profiles_directory is read-only name/role/avatar.
      contracts_visible: {
        Row: Database["public"]["Tables"]["contracts"]["Row"]
        Insert: Database["public"]["Tables"]["contracts"]["Insert"]
        Update: Database["public"]["Tables"]["contracts"]["Update"]
        Relationships: []
      }
      service_requests_visible: {
        Row: Database["public"]["Tables"]["service_requests"]["Row"] & {
          assigned_to: string | null
          gov_entity_type: string | null
          gov_entity_name: string | null
          solicitation_number: string | null
        }
        Insert: Database["public"]["Tables"]["service_requests"]["Insert"] & {
          assigned_to?: string | null
          gov_entity_type?: string | null
          gov_entity_name?: string | null
          solicitation_number?: string | null
        }
        Update: Database["public"]["Tables"]["service_requests"]["Update"] & {
          assigned_to?: string | null
          gov_entity_type?: string | null
          gov_entity_name?: string | null
          solicitation_number?: string | null
        }
        Relationships: []
      }
      profiles_directory: {
        Row: {
          id: string
          org_id: string | null
          full_name: string | null
          first_name: string | null
          last_name: string | null
          role: string | null
          avatar_url: string | null
        }
        Insert: never
        Update: never
        Relationships: []
      }
    }
    Functions: {
      // 0039 client system RPCs/helpers (hand-added).
      accept_client_company_invitation: {
        Args: { p_invitation_id?: string; p_token?: string }
        Returns: Database["public"]["Tables"]["client_company_members"]["Row"]
      }
      claim_client_account: { Args: never; Returns: string }
      client_can: {
        Args: { p_capability: string; p_company_id: string }
        Returns: boolean
      }
      client_company_role: {
        Args: { p_company_id: string }
        Returns: string
      }
      create_client_company: {
        Args: {
          p_address_line1?: string
          p_billing_email?: string
          p_city?: string
          p_country?: string
          p_email?: string
          p_entity_type?: string
          p_legal_name?: string
          p_name: string
          p_org_id?: string
          p_phone?: string
          p_postal_code?: string
          p_state?: string
          p_website?: string
        }
        Returns: Database["public"]["Tables"]["client_companies"]["Row"]
      }
      invite_client_team_member: {
        Args: {
          p_company_id: string
          p_display_name?: string
          p_email: string
          p_team_role?: string
        }
        Returns: {
          expires_at: string
          invitation_id: string
          member_id: string
          token: string
        }[]
      }
      is_client_login: { Args: never; Returns: boolean }
      link_client_company_records: {
        Args: { p_company_id: string }
        Returns: Json
      }
      my_client_company_id: { Args: never; Returns: string }
      my_client_membership: {
        Args: never
        Returns: {
          client_company_id: string
          member_id: string
          team_role: string
        }[]
      }
      remove_client_team_member: {
        Args: { p_member_id: string }
        Returns: Database["public"]["Tables"]["client_company_members"]["Row"]
      }
      set_client_team_member_role: {
        Args: { p_member_id: string; p_team_role: string }
        Returns: Database["public"]["Tables"]["client_company_members"]["Row"]
      }
      current_org_id: { Args: never; Returns: string }
      current_role: { Args: never; Returns: string }
      custom_access_token_hook: { Args: { event: Json }; Returns: Json }
      generate_tracking_id: { Args: { prefix?: string }; Returns: string }
      is_platform_admin: { Args: never; Returns: boolean }
      is_service_role: { Args: never; Returns: boolean }
      my_org_id: { Args: never; Returns: string }
      my_profile_context: {
        Args: never
        Returns: {
          org_id: string
          role: string
        }[]
      }
      my_role: { Args: never; Returns: string }
      report_checksum_sha256: { Args: { payload: Json }; Returns: string }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
