'use client';
import * as React from 'react';
import type { Call, CallEvent } from '@estate/shared';
import { getBrowserSupabase } from '@/lib/supabase/browser';

export interface LiveState {
  calls: Record<string, Call>;
  events: Record<string, CallEvent[]>;
  ready: boolean;
  transport: 'realtime' | 'sse' | 'connecting';
}

type Action =
  | { type: 'snapshot'; calls: Call[]; events: CallEvent[] }
  | { type: 'call'; call: Call }
  | { type: 'event'; event: CallEvent };

function reducer(s: LiveState, a: Action): LiveState {
  switch (a.type) {
    case 'snapshot': {
      const events: Record<string, CallEvent[]> = {};
      for (const e of a.events) (events[e.call_id] ??= []).push(e);
      return {
        ...s,
        ready: true,
        calls: Object.fromEntries(a.calls.map((c) => [c.id, c])),
        events,
      };
    }
    case 'call':
      return { ...s, calls: { ...s.calls, [a.call.id]: { ...s.calls[a.call.id], ...a.call } } };
    case 'event': {
      const list = s.events[a.event.call_id] ?? [];
      if (list.some((e) => e.id === a.event.id)) return s;
      return { ...s, events: { ...s.events, [a.event.call_id]: [...list, a.event] } };
    }
  }
}

/**
 * Live data for the Live Calls page.
 *  - Supabase mode: Supabase Realtime (postgres_changes on call_events + calls), filtered by organization.
 *  - Demo mode: Server-Sent Events from the in-memory store.
 */
export function useLiveFeed(orgId: string, mode: 'mock' | 'supabase'): LiveState {
  const [state, dispatch] = React.useReducer(reducer, {
    calls: {},
    events: {},
    ready: false,
    transport: 'connecting',
  } as LiveState);
  const [transport, setTransport] = React.useState<LiveState['transport']>('connecting');

  React.useEffect(() => {
    let closed = false;
    let cleanup: (() => void) | undefined;

    const loadSnapshot = async () => {
      const res = await fetch('/api/live/snapshot', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { calls: Call[]; events: CallEvent[] };
      if (!closed) dispatch({ type: 'snapshot', ...json });
    };

    (async () => {
      const supabase = mode === 'supabase' ? getBrowserSupabase() : null;
      if (supabase) {
        const channel = supabase
          .channel(`live-${orgId}`)
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'call_events',
              filter: `organization_id=eq.${orgId}`,
            },
            (p: { new: unknown }) => dispatch({ type: 'event', event: p.new as CallEvent }),
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'calls', filter: `organization_id=eq.${orgId}` },
            (p: { new: unknown }) => p.new && dispatch({ type: 'call', call: p.new as Call }),
          )
          .subscribe(async (status: string) => {
            if (status === 'SUBSCRIBED') {
              setTransport('realtime');
              await loadSnapshot(); // after subscribing, so nothing is missed in between
            }
          });
        cleanup = () => void supabase.removeChannel(channel);
      } else {
        await loadSnapshot();
        const es = new EventSource('/api/live/stream');
        es.onopen = () => setTransport('sse');
        es.onmessage = (m) => {
          const msg = JSON.parse(m.data) as { type: string; call?: Call; event?: CallEvent };
          if (msg.type === 'call' && msg.call) dispatch({ type: 'call', call: msg.call });
          if (msg.type === 'event' && msg.event) dispatch({ type: 'event', event: msg.event });
        };
        es.onerror = () => setTransport('connecting');
        cleanup = () => es.close();
      }
    })();
    return () => {
      closed = true;
      cleanup?.();
    };
  }, [orgId, mode]);

  return { ...state, transport };
}
