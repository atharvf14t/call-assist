import type {
  AssistantConfig,
  Call,
  CallEvent,
  CalendarConnection,
  Lead,
  LeadTask,
  Listing,
  NotificationRow,
  OpenQuestion,
  Organization,
  PhoneNumber,
  Profile,
  Showing,
  UsageMonthly,
} from './types';

export interface TableMap {
  organizations: Organization;
  phone_numbers: PhoneNumber;
  listings: Listing;
  leads: Lead;
  lead_tasks: LeadTask;
  calls: Call;
  call_events: CallEvent;
  showings: Showing;
  assistant_configs: AssistantConfig;
  notifications: NotificationRow;
  calendar_connections: CalendarConnection;
  usage_monthly: UsageMonthly;
  open_questions: OpenQuestion;
  profiles: Profile;
}
export type TableName = keyof TableMap;

export interface Query {
  /** equality; array values mean "in" */
  where?: Record<string, unknown>;
  gte?: Record<string, string | number>;
  lte?: Record<string, string | number>;
  lt?: Record<string, string | number>;
  gt?: Record<string, string | number>;
  not?: Record<string, unknown>;
  orderBy?: [string, 'asc' | 'desc'];
  limit?: number;
}

export class UniqueViolationError extends Error {
  constructor(public readonly constraint: string) {
    super(`Unique constraint violated: ${constraint}`);
    this.name = 'UniqueViolationError';
  }
}

export interface ListingMatchFilters {
  status?: string | null;
  listing_type?: string | null;
  min_price?: number | null;
  max_price?: number | null;
  min_beds?: number | null;
  city?: string | null;
  neighborhood?: string | null;
}

/**
 * The only persistence surface the domain logic (tools, post-call, usage, simulator) depends on.
 * Implemented by MemoryStore (mock mode / tests) and SupabaseStore (production).
 */
export interface DataStore {
  readonly kind: 'memory' | 'supabase';
  select<T extends TableName>(table: T, q?: Query): Promise<TableMap[T][]>;
  insert<T extends TableName>(table: T, row: Partial<TableMap[T]>): Promise<TableMap[T]>;
  /** Update rows matching `where`; returns the updated rows. */
  update<T extends TableName>(
    table: T,
    where: Record<string, unknown>,
    patch: Partial<TableMap[T]>,
  ): Promise<TableMap[T][]>;
  upsert<T extends TableName>(
    table: T,
    row: Partial<TableMap[T]>,
    conflictKeys: string[],
  ): Promise<TableMap[T]>;
  remove<T extends TableName>(table: T, where: Record<string, unknown>): Promise<void>;

  /** pgvector similarity search constrained by structured filters. */
  matchListings(
    orgId: string,
    embedding: number[],
    count: number,
    filters: ListingMatchFilters,
  ): Promise<{ id: string; similarity: number }[]>;
  /** Atomic increment of the monthly usage row. */
  addUsage(orgId: string, month: string, seconds: number, cost: number): Promise<UsageMonthly>;
  addDailySpend(day: string, usd: number): Promise<{ usd: number; alerted: boolean }>;
  markDailySpendAlerted(day: string): Promise<void>;
  getDailySpend(day: string): Promise<number>;
  /** true if this id was newly claimed (first delivery); false if it was already processed. */
  claimWebhook(id: string, source: string): Promise<boolean>;
  /** agency_admin only: per-call cost estimates */
  callCosts(orgId: string): Promise<Record<string, number>>;
}

// ───────────────────────── Typed convenience helpers
export async function one<T extends TableName>(
  store: DataStore,
  table: T,
  where: Record<string, unknown>,
): Promise<TableMap[T] | null> {
  const rows = await store.select(table, { where, limit: 1 });
  return rows[0] ?? null;
}

export const repo = {
  org: (s: DataStore, id: string) => one(s, 'organizations', { id }),
  config: (s: DataStore, orgId: string) => one(s, 'assistant_configs', { organization_id: orgId }),
  phone: (s: DataStore, orgId: string) => one(s, 'phone_numbers', { organization_id: orgId }),
  phoneByNumber: (s: DataStore, e164: string) => one(s, 'phone_numbers', { e164 }),
  listing: (s: DataStore, orgId: string, id: string) =>
    one(s, 'listings', { organization_id: orgId, id }),
  lead: (s: DataStore, orgId: string, id: string) =>
    one(s, 'leads', { organization_id: orgId, id }),
  leadByPhone: async (s: DataStore, orgId: string, phone: string) => {
    const rows = await s.select('leads', {
      where: { organization_id: orgId, phone },
      orderBy: ['created_at', 'desc'],
      limit: 1,
    });
    return rows[0] ?? null;
  },
  call: (s: DataStore, id: string) => one(s, 'calls', { id }),
  callBySid: (s: DataStore, sid: string) => one(s, 'calls', { twilio_call_sid: sid }),
  showing: (s: DataStore, orgId: string, id: string) =>
    one(s, 'showings', { organization_id: orgId, id }),
  calendar: (s: DataStore, orgId: string) =>
    one(s, 'calendar_connections', { organization_id: orgId }),
  usage: (s: DataStore, orgId: string, month: string) =>
    one(s, 'usage_monthly', { organization_id: orgId, month }),
};
