import type { Call, CallEvent } from '@estate/shared';

export interface LiveTurn {
  id: string;
  role: 'assistant' | 'caller';
  text: string;
  final: boolean;
  t: number;
}
export interface ToolActivity {
  id: string;
  label: string;
  detail?: string;
  kind: 'search' | 'details' | 'slots' | 'booking' | 'question' | 'transfer' | 'end' | 'lead';
}
export interface CallView {
  call: Call;
  turns: LiveTurn[];
  fields: Record<string, unknown>;
  tools: ToolActivity[];
  showing: { when: string; address: string; name: string } | null;
  returning: { name: string | null } | null;
  ended: boolean;
  transferred: boolean;
  postcallDone: boolean;
  speaking: 'assistant' | 'caller' | null;
  lastEventAt: number;
}

const FIELD_ORDER = [
  'name',
  'intent',
  'budget_max',
  'budget_min',
  'timeline',
  'preferred_areas',
  'beds_needed',
  'financing_status',
  'has_agent',
  'email',
  'phone',
];

export function orderedFields(fields: Record<string, unknown>): [string, unknown][] {
  return FIELD_ORDER.filter(
    (k) => fields[k] !== undefined && fields[k] !== null && fields[k] !== '',
  ).map((k) => [k, fields[k]]);
}

/** Folds the append-only call_events stream into a renderable view. Idempotent for re-delivered events. */
export function deriveView(call: Call, events: CallEvent[]): CallView {
  const turns = new Map<string, LiveTurn>();
  const fields: Record<string, unknown> = {};
  const tools: ToolActivity[] = [];
  let showing: CallView['showing'] = null;
  let returning: CallView['returning'] = null;
  let ended = call.status !== 'in_progress' && call.status !== 'ringing';
  let transferred = false;
  let postcallDone = call.postcall_status === 'done';
  let lastTranscript: { role: 'assistant' | 'caller'; at: number; final: boolean } | null = null;
  let lastEventAt = 0;
  const seen = new Set<string | number>();
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const p = e.payload as Record<string, unknown>;
    const at = new Date(e.ts).getTime();
    lastEventAt = Math.max(lastEventAt, at);
    switch (e.type) {
      case 'transcript': {
        const id = String(p.turn_id ?? e.id);
        const prev = turns.get(id);
        // never let a late partial overwrite a final turn
        if (prev?.final && !p.final) break;
        turns.set(id, {
          id,
          role: p.role as 'assistant' | 'caller',
          text: String(p.text ?? ''),
          final: Boolean(p.final),
          t: Number(p.t ?? 0),
        });
        lastTranscript = { role: p.role as 'assistant' | 'caller', at, final: Boolean(p.final) };
        break;
      }
      case 'lead_update':
        Object.assign(fields, p.fields as Record<string, unknown>);
        tools.push({
          id: String(e.id),
          kind: 'lead',
          label: 'Saved caller details',
          detail: Object.keys(p.fields as object).join(', '),
        });
        break;
      case 'call_context':
        if (p.returning_caller) returning = { name: (p.lead_name as string) ?? null };
        break;
      case 'tool': {
        const name = p.name as string;
        if (name === 'search_listings')
          tools.push({
            id: String(e.id),
            kind: 'search',
            label: 'Searched your listings',
            detail: ((p.results as string[]) ?? []).slice(0, 2).join(' · '),
          });
        else if (name === 'get_listing_details')
          tools.push({
            id: String(e.id),
            kind: 'details',
            label: 'Looked up listing details',
            detail: String(p.listing ?? ''),
          });
        else if (name === 'get_available_slots')
          tools.push({
            id: String(e.id),
            kind: 'slots',
            label: 'Checked your calendar',
            detail: ((p.offered as string[]) ?? []).join(' · '),
          });
        break;
      }
      case 'showing_booked':
        showing = { when: String(p.when), address: String(p.address), name: String(p.name) };
        tools.push({
          id: String(e.id),
          kind: 'booking',
          label: 'Booked a showing',
          detail: `${p.address} · ${p.when}`,
        });
        break;
      case 'open_question':
        tools.push({
          id: String(e.id),
          kind: 'question',
          label: 'Logged an open question',
          detail: String(p.question),
        });
        break;
      case 'transfer':
        transferred = true;
        tools.push({
          id: String(e.id),
          kind: 'transfer',
          label: 'Transferred to agent',
          detail: String(p.reason ?? ''),
        });
        break;
      case 'call_ended':
        ended = true;
        break;
      case 'postcall_done':
        postcallDone = true;
        break;
    }
  }
  const speakingRecently =
    lastTranscript && !lastTranscript.final && Date.now() - lastTranscript.at < 2500;
  return {
    call,
    turns: [...turns.values()].sort((a, b) => a.t - b.t),
    fields,
    tools,
    showing,
    returning,
    ended,
    transferred,
    postcallDone,
    speaking: !ended && speakingRecently ? lastTranscript!.role : null,
    lastEventAt,
  };
}
