export type Profile = { user_id: string; display_name: string; created_at: string };
export type Pairing = { id: string; invited_by: string; accepted_by: string; created_at: string; ended_at: string | null };
export type Invitation = { id: string; invited_by: string; status: string; created_at: string; expires_at: string };
export type HealthRecord = {
  id: string; owner_user_id: string; kind: string; title: string; notes: string; recorded_on: string;
  created_at: string; updated_at: string; deleted_at: string | null;
};
export type ShareGrant = {
  id: string; record_id: string; owner_user_id: string; grantee_user_id: string; pairing_id: string;
  created_at: string; revoked_at: string | null;
};
export type Attachment = {
  id: string; owner_user_id: string; record_id: string; file_name: string; mime: string; byte_size: number;
  status: "ready" | "delete_pending"; created_at: string;
};
export type SleepDetail = {
  record_id: string; owner_user_id: string; wake_date: string; report_timezone: string;
  start_ns: string; end_ns: string; asleep_ns: string | null; rem_ns: string | null;
  deep_ns: string | null; core_ns: string | null; rem_status: "complete" | "partial" | "missing";
  category: "night" | "nap" | "unspecified"; source: "manual" | "legacy_manual" | "legacy_model";
  start_fold: "earlier" | "later" | null; end_fold: "earlier" | "later" | null;
  quality_flags: string[]; version: number;
};
type ReadOnlyTable<Row> = { Row: Row; Insert: never; Update: never; Relationships: [] };
type Command<Args, Result = undefined> = { Args: Args; Returns: Result };

export type Database = {
  public: {
    Tables: {
      profiles: ReadOnlyTable<Profile>;
      pairings: ReadOnlyTable<Pairing>;
      pairing_invitations: ReadOnlyTable<Invitation>;
      health_records: ReadOnlyTable<HealthRecord>;
      record_share_grants: ReadOnlyTable<ShareGrant>;
      health_attachments: ReadOnlyTable<Attachment>;
      sleep_details: ReadOnlyTable<SleepDetail>;
      authorized_users: {
        Row: { user_id: string; created_at: string };
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      olh_save_sleep: Command<{
        p_id: string | null; p_version: number | null; p_local_start: string | null; p_local_end: string | null;
        p_start_fold: string; p_end_fold: string; p_zone: string | null; p_category: string;
        p_asleep_minutes: number | null; p_title: string; p_notes: string;
      }, string>;
      olh_update_profile: Command<{ p_display_name: string }>;
      olh_create_invitation: Command<{ p_email: string }, string>;
      olh_respond_invitation: Command<{ p_code: string; p_accept: boolean }, string | null>;
      olh_cancel_invitation: Command<{ p_invitation: string }>;
      olh_end_pairing: Command<{ p_pairing: string }>;
      olh_save_record: Command<{ p_id: string | null; p_kind: string; p_title: string; p_notes: string; p_recorded_on: string }, string>;
      olh_remove_record: Command<{ p_record: string }>;
      olh_share_record: Command<{ p_record: string }, string>;
      olh_revoke_share: Command<{ p_grant: string }>;
      list_health_profiles: {
        Args: Record<string, never>;
        Returns: { profile_id: string; slot: "partner_a" | "partner_b"; display_name: string | null; report_timezone: string }[];
      };
      list_health_sleep_records: {
        Args: { p_profile_id: string };
        Returns: {
          id: string;
          profile_id: string;
          wake_date: string;
          start_ns: string;
          end_ns: string;
          report_timezone: string;
          asleep_ns: string | null;
          rem_ns: string | null;
          rem_status: "complete" | "partial" | "missing";
        }[];
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};
