import {
  UniqueViolationError,
  type DataStore,
  type ListingMatchFilters,
  type Query,
  type TableMap,
  type TableName,
} from './store';
import type { Listing, UsageMonthly } from './types';
import { cosine } from './embeddings';
import { nowIso, uuid } from './util';

type Row = Record<string, unknown>;

const COLLECTION_DEFAULTS: Partial<Record<TableName, () => Row>> = {
  listings: () => ({
    amenities: [],
    photos: [],
    status: 'active',
    listing_type: 'sale',
    property_type: 'house',
  }),
  leads: () => ({
    preferred_areas: [],
    assigned_listing_ids: [],
    stage: 'new',
    source: 'phone',
    is_spam: false,
  }),
  calls: () => ({
    transcript: [],
    extracted_data: {},
    status: 'in_progress',
    duration_seconds: 0,
    after_hours: false,
    agent_unavailable: false,
    is_spam: false,
    postcall_status: 'pending',
  }),
  showings: () => ({ status: 'scheduled' }),
};

const NO_ID_TABLES = new Set<TableName>(['assistant_configs', 'usage_monthly', 'profiles']);

/** In-memory DataStore. Mirrors the unique constraints of the Postgres schema. */
export class MemoryStore implements DataStore {
  readonly kind = 'memory' as const;
  private tables = new Map<TableName, Row[]>();
  private webhooks = new Set<string>();
  private daily = new Map<string, { usd: number; alerted: boolean }>();
  private seq = 1;
  private lock: Promise<unknown> = Promise.resolve();

  private rows(table: TableName): Row[] {
    let r = this.tables.get(table);
    if (!r) {
      r = [];
      this.tables.set(table, r);
    }
    return r;
  }

  private matches(row: Row, q: Query): boolean {
    for (const [k, v] of Object.entries(q.where ?? {})) {
      const cell = row[k];
      if (Array.isArray(v)) {
        if (!v.includes(cell)) return false;
      } else if (v === null) {
        if (cell !== null && cell !== undefined) return false;
      } else if (cell !== v) return false;
    }
    for (const [k, v] of Object.entries(q.not ?? {})) if (row[k] === v) return false;
    const cmp = (
      map: Record<string, string | number> | undefined,
      test: (a: string | number, b: string | number) => boolean,
    ) =>
      Object.entries(map ?? {}).every(([k, v]) => {
        const cell = row[k] as string | number | null | undefined;
        return cell != null && test(cell, v);
      });
    return (
      cmp(q.gte, (a, b) => a >= b) &&
      cmp(q.lte, (a, b) => a <= b) &&
      cmp(q.lt, (a, b) => a < b) &&
      cmp(q.gt, (a, b) => a > b)
    );
  }

  private checkUnique(table: TableName, row: Row, ignoreIndex = -1): void {
    const rows = this.rows(table);
    const clash = (pred: (r: Row) => boolean, name: string) => {
      if (rows.some((r, i) => i !== ignoreIndex && pred(r))) throw new UniqueViolationError(name);
    };
    if (table === 'showings') {
      if (row.status === 'scheduled')
        clash(
          (r) =>
            r.organization_id === row.organization_id &&
            r.starts_at === row.starts_at &&
            r.status === 'scheduled',
          'showings_no_double_book',
        );
      if (row.idempotency_key)
        clash(
          (r) =>
            r.organization_id === row.organization_id && r.idempotency_key === row.idempotency_key,
          'showings_idem',
        );
    }
    if (table === 'calls' && row.twilio_call_sid)
      clash((r) => r.twilio_call_sid === row.twilio_call_sid, 'calls_twilio_call_sid_key');
    if (table === 'phone_numbers') clash((r) => r.e164 === row.e164, 'phone_numbers_e164_key');
    if (table === 'calendar_connections')
      clash((r) => r.organization_id === row.organization_id, 'calendar_connections_org_key');
    if (table === 'assistant_configs')
      clash((r) => r.organization_id === row.organization_id, 'assistant_configs_pkey');
    if (table === 'usage_monthly')
      clash(
        (r) => r.organization_id === row.organization_id && r.month === row.month,
        'usage_monthly_pkey',
      );
  }

  /** Serialises writes so read-check-write sequences behave like a transaction. */
  private async tx<T>(fn: () => T): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  async select<T extends TableName>(table: T, q: Query = {}): Promise<TableMap[T][]> {
    let out = this.rows(table).filter((r) => this.matches(r, q));
    if (q.orderBy) {
      const [col, dir] = q.orderBy;
      out = [...out].sort((a, b) => {
        const av = a[col] as string | number | null;
        const bv = b[col] as string | number | null;
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        return (av < bv ? -1 : av > bv ? 1 : 0) * (dir === 'asc' ? 1 : -1);
      });
    }
    if (q.limit) out = out.slice(0, q.limit);
    return structuredClone(out) as unknown as TableMap[T][];
  }

  insert<T extends TableName>(table: T, input: Partial<TableMap[T]>): Promise<TableMap[T]> {
    return this.tx(() => {
      const now = nowIso();
      const row: Row = {
        ...(COLLECTION_DEFAULTS[table]?.() ?? {}),
        ...structuredClone(input as Row),
      };
      if (!NO_ID_TABLES.has(table) && row.id == null)
        row.id = table === 'call_events' ? this.seq++ : uuid();
      if (row.created_at === undefined && table !== 'usage_monthly' && table !== 'profiles')
        row.created_at = now;
      if (table === 'call_events' && row.ts === undefined) row.ts = now;
      if ((table === 'listings' || table === 'leads') && row.updated_at === undefined)
        row.updated_at = now;
      this.checkUnique(table, row);
      this.rows(table).push(row);
      return structuredClone(row) as unknown as TableMap[T];
    });
  }

  update<T extends TableName>(
    table: T,
    where: Record<string, unknown>,
    patch: Partial<TableMap[T]>,
  ): Promise<TableMap[T][]> {
    return this.tx(() => {
      const rows = this.rows(table);
      const updated: Row[] = [];
      rows.forEach((r, i) => {
        if (!this.matches(r, { where })) return;
        const next: Row = { ...r, ...structuredClone(patch as Row) };
        if ((table === 'listings' || table === 'leads') && (patch as Row).updated_at === undefined)
          next.updated_at = nowIso();
        this.checkUnique(table, next, i);
        rows[i] = next;
        updated.push(next);
      });
      return structuredClone(updated) as unknown as TableMap[T][];
    });
  }

  async upsert<T extends TableName>(
    table: T,
    row: Partial<TableMap[T]>,
    conflictKeys: string[],
  ): Promise<TableMap[T]> {
    const where = Object.fromEntries(conflictKeys.map((k) => [k, (row as Row)[k]]));
    const updated = await this.update(table, where, row);
    if (updated[0]) return updated[0];
    return this.insert(table, row);
  }

  remove<T extends TableName>(table: T, where: Record<string, unknown>): Promise<void> {
    return this.tx(() => {
      this.tables.set(
        table,
        this.rows(table).filter((r) => !this.matches(r, { where })),
      );
    });
  }

  async matchListings(orgId: string, embedding: number[], count: number, f: ListingMatchFilters) {
    const rows = (this.rows('listings') as unknown as Listing[]).filter((l) => {
      if (l.organization_id !== orgId || !l.embedding) return false;
      if (f.status && l.status !== f.status) return false;
      if (f.listing_type && l.listing_type !== f.listing_type) return false;
      if (f.min_price != null && l.price < f.min_price) return false;
      if (f.max_price != null && l.price > f.max_price) return false;
      if (f.min_beds != null && (l.beds ?? 0) < f.min_beds) return false;
      if (f.city && l.city?.toLowerCase() !== f.city.toLowerCase()) return false;
      if (f.neighborhood && !l.neighborhood?.toLowerCase().includes(f.neighborhood.toLowerCase()))
        return false;
      return true;
    });
    return rows
      .map((l) => ({ id: l.id, similarity: cosine(embedding, l.embedding!) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, count);
  }

  addUsage(orgId: string, month: string, seconds: number, cost: number): Promise<UsageMonthly> {
    return this.tx(() => {
      const rows = this.rows('usage_monthly') as unknown as UsageMonthly[];
      let r = rows.find((x) => x.organization_id === orgId && x.month === month);
      if (!r) {
        r = {
          organization_id: orgId,
          month,
          seconds_used: 0,
          calls_count: 0,
          cost_estimate: 0,
          warned_80: false,
          cap_hit: false,
        };
        rows.push(r);
      }
      r.seconds_used += seconds;
      r.calls_count += 1;
      r.cost_estimate += cost;
      return structuredClone(r);
    });
  }

  addDailySpend(day: string, usd: number) {
    return this.tx(() => {
      const cur = this.daily.get(day) ?? { usd: 0, alerted: false };
      cur.usd += usd;
      this.daily.set(day, cur);
      return { ...cur };
    });
  }
  async markDailySpendAlerted(day: string) {
    const cur = this.daily.get(day) ?? { usd: 0, alerted: false };
    cur.alerted = true;
    this.daily.set(day, cur);
  }
  async getDailySpend(day: string) {
    return this.daily.get(day)?.usd ?? 0;
  }
  async claimWebhook(id: string, source: string) {
    const key = `${source}:${id}`;
    if (this.webhooks.has(key)) return false;
    this.webhooks.add(key);
    return true;
  }
  async callCosts(orgId: string) {
    const out: Record<string, number> = {};
    for (const c of this.rows('calls'))
      if (c.organization_id === orgId && typeof c.estimated_cost === 'number')
        out[c.id as string] = c.estimated_cost;
    return out;
  }
}
