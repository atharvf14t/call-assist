import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import {
  UniqueViolationError,
  type DataStore,
  type ListingMatchFilters,
  type Query,
  type TableMap,
  type TableName,
} from './store';
import type { UsageMonthly } from './types';

// Explicit column lists: never pull the heavy `embedding` vector, and never ask for columns the
// `authenticated` role has been denied (calls.estimated_cost, calendar_connections.encrypted_refresh_token).
const LISTING_COLS =
  'id,organization_id,address,neighborhood,city,price,listing_type,property_type,beds,baths,sqft,lot_size,year_built,hoa_fees,parking,pet_policy,amenities,description,status,photos,showing_instructions,created_at,updated_at';
const CALL_COLS_USER =
  'id,organization_id,lead_id,twilio_call_sid,openai_session_id,from_number,to_number,started_at,ended_at,duration_seconds,status,recording_url,voicemail_url,transcript,summary,extracted_data,sentiment,outcome,after_hours,agent_unavailable,is_spam,postcall_status,created_at';
const CAL_COLS_USER = 'id,organization_id,provider,account_email,calendar_id,created_at';

export interface SupabaseStoreOptions {
  /** true for the service-role client (voice server, seed script); false for per-request user clients. */
  privileged: boolean;
}

export class SupabaseStore implements DataStore {
  readonly kind = 'supabase' as const;
  constructor(
    private db: SupabaseClient,
    private opts: SupabaseStoreOptions,
  ) {}

  private cols(table: TableName): string {
    if (table === 'listings') return LISTING_COLS;
    if (table === 'calls' && !this.opts.privileged) return CALL_COLS_USER;
    if (table === 'calls') return '*';
    if (table === 'calendar_connections' && !this.opts.privileged) return CAL_COLS_USER;
    return '*';
  }

  private fail(error: PostgrestError | null, ctx: string): void {
    if (!error) return;
    if (error.code === '23505') throw new UniqueViolationError(error.message);
    throw new Error(`Supabase ${ctx} failed: ${error.message} (${error.code})`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private applyFilters(qb: any, q: Query) {
    for (const [k, v] of Object.entries(q.where ?? {})) {
      if (Array.isArray(v)) qb = qb.in(k, v);
      else if (v === null) qb = qb.is(k, null);
      else qb = qb.eq(k, v);
    }
    for (const [k, v] of Object.entries(q.not ?? {}))
      qb = v === null ? qb.not(k, 'is', null) : qb.neq(k, v);
    for (const [k, v] of Object.entries(q.gte ?? {})) qb = qb.gte(k, v);
    for (const [k, v] of Object.entries(q.lte ?? {})) qb = qb.lte(k, v);
    for (const [k, v] of Object.entries(q.lt ?? {})) qb = qb.lt(k, v);
    for (const [k, v] of Object.entries(q.gt ?? {})) qb = qb.gt(k, v);
    return qb;
  }

  async select<T extends TableName>(table: T, q: Query = {}): Promise<TableMap[T][]> {
    let qb = this.applyFilters(this.db.from(table).select(this.cols(table)), q);
    if (q.orderBy) qb = qb.order(q.orderBy[0], { ascending: q.orderBy[1] === 'asc' });
    if (q.limit) qb = qb.limit(q.limit);
    const { data, error } = await qb;
    this.fail(error, `select ${table}`);
    return (data ?? []) as unknown as TableMap[T][];
  }

  async insert<T extends TableName>(table: T, row: Partial<TableMap[T]>): Promise<TableMap[T]> {
    const { data, error } = await this.db
      .from(table)
      .insert(row as never)
      .select(this.cols(table))
      .single();
    this.fail(error, `insert ${table}`);
    return data as unknown as TableMap[T];
  }

  async update<T extends TableName>(
    table: T,
    where: Record<string, unknown>,
    patch: Partial<TableMap[T]>,
  ): Promise<TableMap[T][]> {
    const qb = this.applyFilters(this.db.from(table).update(patch as never), { where });
    const { data, error } = await qb.select(this.cols(table));
    this.fail(error, `update ${table}`);
    return (data ?? []) as unknown as TableMap[T][];
  }

  async upsert<T extends TableName>(
    table: T,
    row: Partial<TableMap[T]>,
    conflictKeys: string[],
  ): Promise<TableMap[T]> {
    const { data, error } = await this.db
      .from(table)
      .upsert(row as never, { onConflict: conflictKeys.join(',') })
      .select(this.cols(table))
      .single();
    this.fail(error, `upsert ${table}`);
    return data as unknown as TableMap[T];
  }

  async remove<T extends TableName>(table: T, where: Record<string, unknown>): Promise<void> {
    const { error } = await this.applyFilters(this.db.from(table).delete(), { where });
    this.fail(error, `delete ${table}`);
  }

  async matchListings(orgId: string, embedding: number[], count: number, f: ListingMatchFilters) {
    const { data, error } = await this.db.rpc('match_listings', {
      org: orgId,
      query_embedding: embedding,
      match_count: count,
      p_status: f.status ?? null,
      p_listing_type: f.listing_type ?? null,
      p_min_price: f.min_price ?? null,
      p_max_price: f.max_price ?? null,
      p_min_beds: f.min_beds ?? null,
      p_city: f.city ?? null,
      p_neighborhood: f.neighborhood ?? null,
    });
    this.fail(error, 'match_listings');
    return ((data ?? []) as { id: string; similarity: number }[]).map((r) => ({
      id: r.id,
      similarity: r.similarity,
    }));
  }

  async addUsage(
    orgId: string,
    month: string,
    seconds: number,
    cost: number,
  ): Promise<UsageMonthly> {
    const { data, error } = await this.db.rpc('add_usage', {
      org: orgId,
      p_month: month,
      p_seconds: seconds,
      p_cost: cost,
    });
    this.fail(error, 'add_usage');
    return data as UsageMonthly;
  }

  async addDailySpend(day: string, usd: number) {
    const { data, error } = await this.db.rpc('add_daily_spend', { p_day: day, p_usd: usd });
    this.fail(error, 'add_daily_spend');
    const r = data as { usd: number; alerted: boolean };
    return { usd: Number(r.usd), alerted: r.alerted };
  }

  async markDailySpendAlerted(day: string) {
    const { error } = await this.db.from('daily_spend').update({ alerted: true }).eq('day', day);
    this.fail(error, 'daily_spend alerted');
  }

  async getDailySpend(day: string) {
    const { data, error } = await this.db
      .from('daily_spend')
      .select('usd')
      .eq('day', day)
      .maybeSingle();
    this.fail(error, 'daily_spend');
    return Number((data as { usd: number } | null)?.usd ?? 0);
  }

  async claimWebhook(id: string, source: string) {
    const { error } = await this.db
      .from('webhook_events')
      .insert({ id: `${source}:${id}`, source });
    if (error?.code === '23505') return false;
    this.fail(error, 'claimWebhook');
    return true;
  }

  async callCosts(orgId: string) {
    const { data, error } = await this.db.rpc('call_costs', { org: orgId });
    this.fail(error, 'call_costs');
    const out: Record<string, number> = {};
    for (const r of (data ?? []) as { call_id: string; estimated_cost: number | null }[]) {
      if (r.estimated_cost != null) out[r.call_id] = Number(r.estimated_cost);
    }
    return out;
  }
}
