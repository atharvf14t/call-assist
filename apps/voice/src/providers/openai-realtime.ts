import type { Logger } from '@estate/shared';
import type {
  IncomingCall,
  ProviderConnection,
  ProviderEvent,
  SessionSetup,
  VoiceProvider,
} from './types';
import {
  defaultSocketFactory,
  RecentIds,
  toText,
  WS_OPEN,
  type SocketFactory,
  type SocketLike,
} from './ws-util';

export interface RealtimeConfig {
  apiKey: string;
  projectId: string;
  /** e.g. gpt-realtime-2.1 */
  model: string;
  sipHost: string;
  baseUrl?: string;
  wsBase?: string;
  fetchImpl?: typeof fetch;
  socketFactory?: SocketFactory;
  log: Logger;
  maxReconnects?: number;
}

/**
 * Alternative provider: the OpenAI Realtime API over SIP (realtime.call.incoming → accept → WebSocket with call_id).
 * Selected with VOICE_PROVIDER=openai-realtime. Same tools and prompts; the model runs the function calls itself.
 * Barge-in uses the Realtime server VAD (interrupt_response), so no client truncation is needed on SIP.
 */
export class OpenAIRealtimeProvider implements VoiceProvider {
  readonly name = 'openai-realtime' as const;
  readonly incomingEventTypes = ['realtime.call.incoming'] as const;
  private base: string;
  private wsBase: string;
  private fetchImpl: typeof fetch;
  private sockets: SocketFactory;

  constructor(private cfg: RealtimeConfig) {
    this.base = cfg.baseUrl ?? 'https://api.openai.com/v1';
    this.wsBase = cfg.wsBase ?? 'wss://api.openai.com/v1';
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.sockets = cfg.socketFactory ?? defaultSocketFactory;
  }

  sipUri(): string {
    return `sip:${this.cfg.projectId}@${this.cfg.sipHost};transport=tls`;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.cfg.apiKey}`, 'Content-Type': 'application/json' };
  }

  parseIncoming(event: unknown): IncomingCall | null {
    const e = event as {
      type?: string;
      data?: { call_id?: string; sip_headers?: { name: string; value: string }[] };
    };
    if (e?.type !== 'realtime.call.incoming' || !e.data?.call_id) return null;
    const headers: Record<string, string> = {};
    for (const h of e.data.sip_headers ?? []) headers[h.name.toLowerCase()] = h.value;
    const num = (v?: string) => /sip:([^@;>]+)@/.exec(v ?? '')?.[1] ?? null;
    return { sessionId: e.data.call_id, headers, from: num(headers.from), to: num(headers.to) };
  }

  async accept(call: IncomingCall, setup: SessionSetup, signal?: AbortSignal): Promise<void> {
    const body = {
      type: 'realtime',
      model: this.cfg.model,
      instructions: setup.combinedInstructions,
      audio: {
        output: { voice: setup.voice },
        input: { transcription: { model: 'gpt-4o-mini-transcribe' } },
      },
      tools: setup.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
      tool_choice: 'auto',
    };
    const res = await this.fetchImpl(
      `${this.base}/realtime/calls/${encodeURIComponent(call.sessionId)}/accept`,
      { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal },
    );
    if (!res.ok)
      throw new Error(
        `Realtime accept failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
      );
  }

  async reject(call: IncomingCall, sipStatus: number): Promise<void> {
    const res = await this.fetchImpl(
      `${this.base}/realtime/calls/${encodeURIComponent(call.sessionId)}/reject`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ status_code: sipStatus }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok && res.status !== 409) throw new Error(`Realtime reject failed (${res.status})`);
  }

  async hangup(call: IncomingCall): Promise<void> {
    const res = await this.fetchImpl(
      `${this.base}/realtime/calls/${encodeURIComponent(call.sessionId)}/hangup`,
      { method: 'POST', headers: this.headers(), signal: AbortSignal.timeout(5000) },
    );
    if (!res.ok) throw new Error(`Realtime hangup failed (${res.status})`);
  }

  async connect(
    call: IncomingCall,
    onEvent: (e: ProviderEvent) => void,
  ): Promise<ProviderConnection> {
    const { log } = this.cfg;
    const url = `${this.wsBase}/realtime?call_id=${encodeURIComponent(call.sessionId)}`;
    const startedAt = Date.now();
    const seen = new RecentIds();
    const pending = new Set<string>();
    const assistantBuf = new Map<string, string>();
    let sock: SocketLike | null = null;
    let finished = false;
    let greeted = false;
    let seq = 0;
    const send = (obj: Record<string, unknown>) => {
      if (sock && sock.readyState === WS_OPEN)
        sock.send(JSON.stringify({ event_id: `srv_${++seq}`, ...obj }));
    };
    const finish = (reason: string) => {
      if (finished) return;
      finished = true;
      onEvent({ type: 'closed', reason, seconds: Math.round((Date.now() - startedAt) / 1000) });
    };

    const handle = (raw: string) => {
      let m: Record<string, any>;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (seen.seen(m.event_id as string | undefined)) return;
      switch (m.type) {
        case 'session.created':
        case 'session.updated':
          if (!greeted) {
            greeted = true;
            onEvent({ type: 'ready' });
          }
          break;
        case 'conversation.item.input_audio_transcription.completed':
          if (m.transcript)
            onEvent({
              type: 'transcript',
              role: 'caller',
              text: String(m.transcript),
              startMs: Date.now() - startedAt,
              complete: true,
            });
          break;
        case 'response.output_audio_transcript.delta':
          if (m.delta)
            onEvent({
              type: 'transcript',
              role: 'assistant',
              text: String(m.delta),
              startMs: Date.now() - startedAt,
            });
          break;
        case 'response.output_item.done':
          if (m.item?.type === 'function_call' && m.item.call_id && !pending.has(m.item.call_id)) {
            pending.add(m.item.call_id);
            onEvent({
              type: 'tool_call',
              callId: m.item.call_id,
              name: m.item.name,
              args: m.item.arguments ?? '{}',
            });
          }
          break;
        case 'error':
          log.warn({ error: m.error }, 'Realtime error event');
          onEvent({
            type: 'error',
            message: `${m.error?.code ?? ''}: ${m.error?.message ?? 'unknown'}`,
            fatal: false,
          });
          break;
        default:
          break;
      }
    };
    void assistantBuf;

    let reconnecting = false;
    const open = (): Promise<void> =>
      new Promise((resolve, reject) => {
        const s = this.sockets(url, { Authorization: `Bearer ${this.cfg.apiKey}` });
        sock = s;
        let opened = false;
        s.on('open', () => {
          opened = true;
          if (!greeted) {
            // Speak first: greet with the exact opening line, then listen.
            send({
              type: 'response.create',
              response: {
                instructions:
                  'Greet the caller now in English. Say the opening line below, including the AI disclosure and any recording notice, then pause and listen.',
              },
            });
            greeted = true;
            onEvent({ type: 'ready' });
          }
          resolve();
        });
        s.on('message', (d) => handle(toText(d)));
        s.on('error', (err) => !opened && reject(err));
        s.on('close', () => {
          if (!opened) return reject(new Error('socket closed before opening'));
          if (finished || reconnecting) return;
          // A dropped socket usually means the caller hung up; try once to re-attach, otherwise close the call out.
          reconnecting = true;
          setTimeout(() => {
            open()
              .then(() => (reconnecting = false))
              .catch(() => {
                reconnecting = false;
                finish('connection_lost');
              });
          }, 300);
        });
      });
    await open();
    void this.cfg.maxReconnects;

    return {
      submitToolResult: (callId, output) => {
        send({
          type: 'conversation.item.create',
          item: { type: 'function_call_output', call_id: callId, output },
        });
        pending.delete(callId);
        if (pending.size === 0) send({ type: 'response.create' });
      },
      sendInstruction: (text) => {
        send({
          type: 'conversation.item.create',
          item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] },
        });
        send({ type: 'response.create' });
      },
      close: () => {
        finish('close_requested');
        try {
          sock?.close();
        } catch {
          /* already closed */
        }
      },
    };
  }
}
