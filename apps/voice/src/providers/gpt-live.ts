import { sleep, type Logger } from '@estate/shared';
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

export interface GptLiveConfig {
  apiKey: string;
  projectId: string;
  /** GPT-Live voice model, e.g. gpt-live-1.1 */
  model: string;
  /** Reasoning model GPT-Live delegates to (runs our function tools). */
  backendModel: string;
  sipHost: string;
  baseUrl?: string;
  wsBase?: string;
  fetchImpl?: typeof fetch;
  socketFactory?: SocketFactory;
  log: Logger;
  maxReconnects?: number;
}

const GREETING_PREFIX =
  'Greet the caller now in English. Say the following opening, naturally and exactly in substance, including the AI disclosure and any recording notice, then pause and listen: ';

/**
 * GPT-Live over SIP (Twilio <Dial><Sip> → OpenAI), documented flow:
 *   live.transport.incoming webhook → POST /v1/live/sessions/{id}/accept → sideband wss://…/attach.
 * Tools run through Responses delegation: the backend model emits function calls, we execute them and return
 * function_call_output items, then resume with response.create. Barge-in is handled by the live model itself
 * (it owns the audio path); we only mark interrupted turns in the transcript.
 */
export class GptLiveProvider implements VoiceProvider {
  readonly name = 'gpt-live' as const;
  readonly incomingEventTypes = ['live.transport.incoming', 'live.call.incoming'] as const;
  private base: string;
  private wsBase: string;
  private fetchImpl: typeof fetch;
  private sockets: SocketFactory;

  constructor(private cfg: GptLiveConfig) {
    this.base = cfg.baseUrl ?? 'https://api.openai.com/v1';
    this.wsBase = cfg.wsBase ?? 'wss://api.openai.com/v1';
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.sockets = cfg.socketFactory ?? defaultSocketFactory;
  }

  sipUri(): string {
    return `sip:${this.cfg.projectId}@${this.cfg.sipHost};transport=tls`;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.cfg.apiKey}`,
      'Content-Type': 'application/json',
      ...(this.cfg.projectId ? { 'OpenAI-Project': this.cfg.projectId } : {}),
    };
  }

  parseIncoming(event: unknown): IncomingCall | null {
    const e = event as {
      type?: string;
      data?: {
        type?: string;
        session_id?: string;
        sip_headers?: { name: string; value: string }[];
      };
    };
    if (!e?.type || !this.incomingEventTypes.includes(e.type as 'live.transport.incoming'))
      return null;
    const d = e.data;
    // Deprecated live.call.incoming has no data.type; new events must be SIP.
    if (!d?.session_id || (d.type !== undefined && d.type !== 'sip')) return null;
    const headers: Record<string, string> = {};
    for (const h of d.sip_headers ?? []) headers[h.name.toLowerCase()] = h.value;
    const num = (v?: string) => /sip:([^@;>]+)@/.exec(v ?? '')?.[1] ?? null;
    return { sessionId: d.session_id, headers, from: num(headers.from), to: num(headers.to) };
  }

  async accept(call: IncomingCall, setup: SessionSetup, signal?: AbortSignal): Promise<void> {
    const body = {
      session: {
        type: 'live',
        model: this.cfg.model,
        instructions: setup.voiceInstructions,
        audio: { output: { voice: setup.voice } },
        // The greeting is requested up-front so the assistant speaks before the caller does.
        input: [
          {
            type: 'message',
            role: 'developer',
            content: [{ type: 'input_text', text: GREETING_PREFIX + `"${setup.openingLine}"` }],
          },
        ],
        delegation: {
          type: 'responses',
          responses: {
            model: this.cfg.backendModel,
            instructions: setup.backendInstructions,
            tools: setup.tools.map((t) => ({
              type: 'function',
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
            tool_choice: 'auto',
            parallel_tool_calls: false,
          },
        },
      },
    };
    const res = await this.fetchImpl(
      `${this.base}/live/sessions/${encodeURIComponent(call.sessionId)}/accept`,
      { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal },
    );
    if (!res.ok)
      throw new Error(
        `GPT-Live accept failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
      );
  }

  async reject(call: IncomingCall, sipStatus: number): Promise<void> {
    const res = await this.fetchImpl(
      `${this.base}/live/sessions/${encodeURIComponent(call.sessionId)}/reject`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ status_code: sipStatus }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok && res.status !== 409) throw new Error(`GPT-Live reject failed (${res.status})`);
  }

  async hangup(call: IncomingCall): Promise<void> {
    const res = await this.fetchImpl(
      `${this.base}/live/sessions/${encodeURIComponent(call.sessionId)}/hangup`,
      { method: 'POST', headers: this.headers(), signal: AbortSignal.timeout(5000) },
    );
    if (!res.ok) throw new Error(`GPT-Live hangup failed (${res.status})`);
  }

  async connect(
    call: IncomingCall,
    onEvent: (e: ProviderEvent) => void,
  ): Promise<ProviderConnection> {
    const { log } = this.cfg;
    const url = `${this.wsBase}/live/sessions/${encodeURIComponent(call.sessionId)}/attach`;
    const seen = new RecentIds();
    const pendingCalls = new Set<string>();
    let sock: SocketLike | null = null;
    let finished = false; // session.closed received or we closed on purpose
    let readyEmitted = false;
    let eventSeq = 0;
    const send = (obj: Record<string, unknown>) => {
      if (sock && sock.readyState === WS_OPEN)
        sock.send(
          JSON.stringify({ event_id: `srv_${call.sessionId.slice(-8)}_${++eventSeq}`, ...obj }),
        );
      else log.warn({ type: obj.type }, 'sideband not open; command dropped');
    };

    const handle = (raw: string) => {
      let m: Record<string, any>;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (seen.seen(m.event_id as string | undefined)) return; // replayed after (re)attach
      switch (m.type) {
        case 'session.started':
          if (!readyEmitted) {
            readyEmitted = true;
            onEvent({ type: 'ready' });
          }
          break;
        case 'session.input_transcript.delta':
          if (m.delta)
            onEvent({
              type: 'transcript',
              role: 'caller',
              text: String(m.delta),
              startMs: Number(m.start_ms ?? 0),
            });
          break;
        case 'session.output_transcript.delta':
          if (m.delta)
            onEvent({
              type: 'transcript',
              role: 'assistant',
              text: String(m.delta),
              startMs: Number(m.start_ms ?? 0),
            });
          break;
        case 'session.usage.updated':
          if (typeof m.usage?.seconds === 'number')
            onEvent({ type: 'usage', seconds: m.usage.seconds });
          break;
        case 'response.event': {
          // Responses delegation: dispatch on the nested event type.
          const inner = m.event as
            | {
                type?: string;
                item?: { type?: string; call_id?: string; name?: string; arguments?: string };
              }
            | undefined;
          if (
            inner?.type === 'response.output_item.done' &&
            inner.item?.type === 'function_call' &&
            inner.item.call_id &&
            inner.item.name
          ) {
            if (pendingCalls.has(inner.item.call_id)) break;
            pendingCalls.add(inner.item.call_id);
            onEvent({
              type: 'tool_call',
              callId: inner.item.call_id,
              name: inner.item.name,
              args: inner.item.arguments ?? '{}',
            });
          }
          break;
        }
        case 'session.closed':
          finished = true;
          onEvent({
            type: 'closed',
            reason: String(m.reason ?? 'closed'),
            seconds: typeof m.usage?.seconds === 'number' ? m.usage.seconds : null,
          });
          break;
        case 'error': {
          const code = String(m.error?.code ?? '');
          const message = `${code}: ${m.error?.message ?? 'unknown error'}`;
          log.warn({ code, message: m.error?.message }, 'GPT-Live error event');
          // Validation errors are non-fatal per the docs; everything else is surfaced but the call continues.
          onEvent({ type: 'error', message, fatal: false });
          break;
        }
        default:
          break;
      }
    };

    const open = (): Promise<void> =>
      new Promise((resolve, reject) => {
        const s = this.sockets(url, {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          ...(this.cfg.projectId ? { 'OpenAI-Project': this.cfg.projectId } : {}),
        });
        sock = s;
        let opened = false;
        s.on('open', () => ((opened = true), resolve()));
        s.on('message', (d) => handle(toText(d)));
        s.on('error', (err) => {
          log.warn({ err: err.message }, 'sideband socket error');
          if (!opened) reject(err);
        });
        s.on('close', () => {
          if (!opened) return reject(new Error('sideband closed before opening'));
          if (finished) return;
          void reconnect();
        });
      });

    let reconnecting = false;
    const reconnect = async () => {
      if (reconnecting || finished) return;
      reconnecting = true;
      const max = this.cfg.maxReconnects ?? 5;
      for (let attempt = 1; attempt <= max && !finished; attempt++) {
        await sleep(Math.min(250 * 2 ** (attempt - 1), 2000));
        try {
          await open(); // the server replays the last 3s; RecentIds drops duplicates
          log.info({ attempt }, 'sideband reconnected');
          reconnecting = false;
          return;
        } catch (e) {
          log.warn({ attempt, err: String(e) }, 'sideband reconnect failed');
        }
      }
      reconnecting = false;
      if (!finished)
        onEvent({
          type: 'error',
          message: 'Sideband connection lost and could not be re-established',
          fatal: true,
        });
    };

    await open();

    return {
      submitToolResult: (callId, output) => {
        send({
          type: 'response.item.create',
          item: { type: 'function_call_output', call_id: callId, output },
        });
        pendingCalls.delete(callId);
        // Resume the backend only once every outstanding call has a result.
        if (pendingCalls.size === 0) send({ type: 'response.create' });
      },
      sendInstruction: (text) =>
        send({
          type: 'session.instructions.append',
          delegation_id: null,
          content: text.slice(0, 1800),
        }),
      close: () => {
        send({ type: 'session.close' });
        // keep the socket open for session.closed (final usage); the runtime closes it when it arrives or on timeout
        setTimeout(() => {
          finished = true;
          try {
            sock?.close();
          } catch {
            /* already closed */
          }
        }, 8000).unref?.();
      },
    };
  }
}
