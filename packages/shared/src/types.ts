export type Role = 'owner' | 'member' | 'agency_admin';
export type ListingType = 'sale' | 'rent';
export type ListingStatus = 'active' | 'pending' | 'sold';
export type Intent = 'buy' | 'rent' | 'sell' | 'browsing';
export type Score = 'hot' | 'warm' | 'cold';
export type Stage =
  'new' | 'qualified' | 'showing_booked' | 'showing_done' | 'negotiating' | 'won' | 'lost';
export const STAGES: Stage[] = [
  'new',
  'qualified',
  'showing_booked',
  'showing_done',
  'negotiating',
  'won',
  'lost',
];
export type CallStatus =
  'ringing' | 'in_progress' | 'completed' | 'failed' | 'forwarded' | 'voicemail';
export type CallOutcome =
  | 'showing_booked'
  | 'info_provided'
  | 'callback_needed'
  | 'transferred'
  | 'voicemail'
  | 'abandoned';
export type Sentiment = 'positive' | 'neutral' | 'negative';
export type ShowingStatus = 'scheduled' | 'completed' | 'cancelled' | 'no_show';

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const DAY_KEYS: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export type BusinessHours = Record<DayKey, { start: string; end: string }[]>;

export interface Organization {
  id: string;
  name: string;
  timezone: string;
  business_hours: BusinessHours;
  plan: string;
  estimated_deal_value: number;
  conversion_rate: number;
  monthly_minute_cap: number;
  cap_fallback: 'forward' | 'voicemail';
  data_retention_days: number;
  owner_phone: string | null;
  owner_email: string | null;
  onboarding_step: number;
  created_at: string;
}

export interface Membership {
  user_id: string;
  organization_id: string;
  role: Role;
}

export interface PhoneNumber {
  id: string;
  organization_id: string;
  e164: string;
  twilio_sid: string | null;
  forward_to_number: string | null;
}

export interface Listing {
  id: string;
  organization_id: string;
  address: string;
  neighborhood: string | null;
  city: string | null;
  price: number;
  listing_type: ListingType;
  property_type: string;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  lot_size: number | null;
  year_built: number | null;
  hoa_fees: number | null;
  parking: string | null;
  pet_policy: string | null;
  amenities: string[];
  description: string | null;
  status: ListingStatus;
  photos: string[];
  showing_instructions: string | null;
  embedding?: number[] | null;
  created_at: string;
  updated_at: string;
}

export interface Lead {
  id: string;
  organization_id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  intent: Intent | null;
  budget_min: number | null;
  budget_max: number | null;
  timeline: string | null;
  preferred_areas: string[];
  beds_needed: number | null;
  financing_status: string | null;
  has_agent: boolean | null;
  notes: string | null;
  score: Score | null;
  score_reason: string | null;
  stage: Stage;
  source: string;
  assigned_listing_ids: string[];
  is_spam: boolean;
  created_at: string;
  updated_at: string;
}

export interface TranscriptTurn {
  role: 'caller' | 'assistant' | 'system';
  text: string;
  /** milliseconds from the start of the call */
  t: number;
}

export interface Call {
  id: string;
  organization_id: string;
  lead_id: string | null;
  twilio_call_sid: string | null;
  openai_session_id: string | null;
  from_number: string | null;
  to_number: string | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  status: CallStatus;
  recording_url: string | null;
  voicemail_url: string | null;
  transcript: TranscriptTurn[];
  summary: string | null;
  extracted_data: Record<string, unknown>;
  sentiment: Sentiment | null;
  outcome: CallOutcome | null;
  after_hours: boolean;
  agent_unavailable: boolean;
  is_spam: boolean;
  postcall_status: 'pending' | 'processing' | 'done' | 'failed';
  /** agency_admin only */
  estimated_cost?: number | null;
  created_at: string;
}

export interface CallEvent {
  id: number | string;
  organization_id: string;
  call_id: string;
  type: string;
  payload: Record<string, unknown>;
  ts: string;
}

export interface Showing {
  id: string;
  organization_id: string;
  lead_id: string | null;
  listing_id: string | null;
  call_id: string | null;
  starts_at: string;
  ends_at: string;
  google_event_id: string | null;
  status: ShowingStatus;
  idempotency_key: string | null;
  reminder_sent_at: string | null;
  created_at: string;
}

export interface TransferRules {
  allow_transfer: boolean;
  transfer_during_hours_only: boolean;
  hot_lead_transfer: boolean;
}

export interface Faq {
  question: string;
  answer: string;
}

export interface AssistantConfig {
  organization_id: string;
  greeting: string;
  ai_disclosure_text: string;
  recording_enabled: boolean;
  recording_notice_text: string;
  voice: string;
  tone: string;
  qualification_questions: string[];
  faqs: Faq[];
  business_hours_behavior: string;
  transfer_rules: TransferRules;
  showing_duration_minutes: number;
  buffer_minutes: number;
  min_notice_hours: number;
  after_hours_behavior: 'ai_full' | 'ai_message_only' | 'forward';
  updated_at: string;
}

export interface NotificationRow {
  id: string;
  organization_id: string;
  kind: string;
  channel: 'sms' | 'email' | 'in_app';
  recipient: string | null;
  subject: string | null;
  body: string;
  status: string;
  related_call_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface CalendarConnection {
  id: string;
  organization_id: string;
  provider: string;
  account_email: string | null;
  calendar_id: string;
  encrypted_refresh_token: string;
  created_at: string;
}

export interface UsageMonthly {
  organization_id: string;
  month: string; // YYYY-MM-01
  seconds_used: number;
  calls_count: number;
  cost_estimate: number;
  warned_80: boolean;
  cap_hit: boolean;
}

export interface OpenQuestion {
  id: string;
  organization_id: string;
  call_id: string | null;
  listing_id: string | null;
  lead_id: string | null;
  question: string;
  resolved: boolean;
  created_at: string;
}

export interface LeadTask {
  id: string;
  organization_id: string;
  lead_id: string | null;
  title: string;
  due_at: string | null;
  done: boolean;
  created_at: string;
}

export interface Profile {
  id: string;
  email: string | null;
  full_name: string | null;
}

export interface Slot {
  starts_at: string; // ISO UTC
  ends_at: string;
  label: string; // human label in org tz
}
