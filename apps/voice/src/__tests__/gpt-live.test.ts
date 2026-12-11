import { noopLogger } from '@estate/shared';
import { describe, expect, it } from 'vitest';
import { GptLiveProvider } from '../providers/gpt-live';
import type { ProviderEvent, SessionSetup } from '../providers';
import type { SocketLike } from '../providers/ws-util';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Record<string, any>[] = [];
  private h: Record<string, ((...a: any[]) => void)[]> = {};
  on(ev: string, cb: (...a: any[]) => void) {
    (this.h[ev] ??= []).push(cb);
    return this;
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.readyState = 3;
    this.fire('close', 1000);
  }
  fire(ev: string, ...a: any[]) {
    (this.h[ev] ?? []).forEach((f) => f(...a));
  }
  open() {
    this.readyState = 1;
    this.fire('open');
  }
  push(m: Record<string, unknown>) {
    this.fire('message', JSON.stringify(m));
  }
}

const setup: SessionSetup = {
  voiceInstructions: 'voice rules',
  backendInstructions: 'backend rules',
  combinedInstructions: 'all rules',
  openingLine: 'Hi, this is the AI assistant for Test Realty.',
  voice: 'marin',
  tools: [
    {
      name: 'search_listings',
      description: 'find',
      parameters: { type: 'object', properties: {} },
    } as any,
  ],
};

function make(opts: { onFetch?: (url: string, init: RequestInit) => Response } = {}) {
  const sockets: FakeSocket[] = [];
  const fetches: { url: string; init: RequestInit }[] = [];
  const p = new GptLiveProvider({
    apiKey: 'sk-test',
    projectId: 'proj_1',
    model: 'gpt-live-1.1',
    backendModel: 'backend-model',
    sipHost: 'sip.api.openai.com',
    log: noopLogger,
    fetchImpl: (async (url: string, init: RequestInit) => {
      fetches.push({ url, init });
      return opts.onFetch?.(url, init) ?? new Response('{}', { status: 200 });
    }) as unknown as typeof fetch,
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      queueMicrotask(() => s.open());
      return s;
    },
  });
  return { p, sockets, fetches };
}

describe('GptLiveProvider', () => {
  it('builds the SIP URI for the configured project', () => {
    expect(make().p.sipUri()).toBe('sip:proj_1@sip.api.openai.com;transport=tls');
  });

  it('parses an incoming SIP session and its custom headers', () => {
    const { p } = make();
    const inc = p.parseIncoming({
      type: 'live.transport.incoming',
      data: {
        type: 'sip',
        session_id: 'sess_9',
        sip_headers: [
          { name: 'X-CallSid', value: 'CA9' },
          { name: 'From', value: '<sip:+13125550100@twilio.com>' },
        ],
      },
    });
    expect(inc).toMatchObject({ sessionId: 'sess_9', from: '+13125550100' });
    expect(inc!.headers['x-callsid']).toBe('CA9');
    expect(p.parseIncoming({ type: 'other', data: {} })).toBeNull();
    expect(
      p.parseIncoming({
        type: 'live.transport.incoming',
        data: { type: 'webrtc', session_id: 'x' },
      }),
    ).toBeNull();
  });

  it('accepts with live model, delegation tools, greeting input and the project header', async () => {
    const { p, fetches } = make();
    await p.accept({ sessionId: 'sess_1', headers: {}, from: null, to: null }, setup);
    const f = fetches[0]!;
    expect(f.url).toBe('https://api.openai.com/v1/live/sessions/sess_1/accept');
    expect((f.init.headers as Record<string, string>)['OpenAI-Project']).toBe('proj_1');
    const body = JSON.parse(f.init.body as string);
    expect(body.session).toMatchObject({
      type: 'live',
      model: 'gpt-live-1.1',
      instructions: 'voice rules',
      audio: { output: { voice: 'marin' } },
    });
    expect(body.session.delegation.responses).toMatchObject({
      model: 'backend-model',
      instructions: 'backend rules',
      parallel_tool_calls: false,
      tool_choice: 'auto',
    });
    expect(body.session.delegation.responses.tools[0]).toMatchObject({
      type: 'function',
      name: 'search_listings',
    });
    expect(body.session.input[0].content[0].text).toContain(setup.openingLine);
  });

  it('throws a descriptive error when accept is refused', async () => {
    const { p } = make({ onFetch: () => new Response('nope', { status: 400 }) });
    await expect(
      p.accept({ sessionId: 's', headers: {}, from: null, to: null }, setup),
    ).rejects.toThrow(/accept failed \(400\)/);
  });

  it('maps sideband events to provider events and returns tool results in order', async () => {
    const { p, sockets } = make();
    const events: ProviderEvent[] = [];
    const conn = await p.connect({ sessionId: 'sess_2', headers: {}, from: null, to: null }, (e) =>
      events.push(e),
    );
    const s = sockets[0]!;
    s.push({ event_id: 'e1', type: 'session.started' });
    s.push({
      event_id: 'e2',
      type: 'session.output_transcript.delta',
      delta: 'Hello there',
      start_ms: 10,
    });
    s.push({ event_id: 'e3', type: 'session.input_transcript.delta', delta: 'Hi', start_ms: 2100 });
    s.push({ event_id: 'e3', type: 'session.input_transcript.delta', delta: 'Hi', start_ms: 2100 }); // replayed
    s.push({
      event_id: 'e4',
      type: 'response.event',
      event: {
        type: 'response.output_item.done',
        item: {
          type: 'function_call',
          call_id: 'c1',
          name: 'search_listings',
          arguments: '{"query":"condo"}',
        },
      },
    });
    s.push({ event_id: 'e5', type: 'session.usage.updated', usage: { seconds: 12 } });
    s.push({ event_id: 'e6', type: 'error', error: { code: 'invalid_value', message: 'bad' } });

    expect(events.map((e) => e.type)).toEqual([
      'ready',
      'transcript',
      'transcript',
      'tool_call',
      'usage',
      'error',
    ]);
    expect(events[1]).toMatchObject({ role: 'assistant', text: 'Hello there' });
    expect(events[2]).toMatchObject({ role: 'caller', text: 'Hi' });
    expect(events[3]).toMatchObject({
      callId: 'c1',
      name: 'search_listings',
      args: '{"query":"condo"}',
    });
    expect(events[5]).toMatchObject({ type: 'error', fatal: false });

    conn.submitToolResult('c1', '{"ok":true}');
    expect(s.sent.map((m) => m.type)).toEqual(['response.item.create', 'response.create']);
    expect(s.sent[0]).toMatchObject({
      item: { type: 'function_call_output', call_id: 'c1', output: '{"ok":true}' },
    });
    expect(new Set(s.sent.map((m) => m.event_id)).size).toBe(2); // unique client event ids
  });

  it('only resumes the backend once every outstanding tool call has a result', async () => {
    const { p, sockets } = make();
    const conn = await p.connect(
      { sessionId: 's', headers: {}, from: null, to: null },
      () => undefined,
    );
    const s = sockets[0]!;
    const call = (id: string, n: string) => ({
      event_id: `x${id}`,
      type: 'response.event',
      event: {
        type: 'response.output_item.done',
        item: { type: 'function_call', call_id: id, name: n, arguments: '{}' },
      },
    });
    s.push(call('a', 'one'));
    s.push(call('b', 'two'));
    conn.submitToolResult('a', '1');
    expect(s.sent.map((m) => m.type)).toEqual(['response.item.create']);
    conn.submitToolResult('b', '2');
    expect(s.sent.map((m) => m.type)).toEqual([
      'response.item.create',
      'response.item.create',
      'response.create',
    ]);
  });

  it('emits closed with final usage on session.closed and does not reconnect afterwards', async () => {
    const { p, sockets } = make();
    const events: ProviderEvent[] = [];
    await p.connect({ sessionId: 's', headers: {}, from: null, to: null }, (e) => events.push(e));
    sockets[0]!.push({
      event_id: 'z',
      type: 'session.closed',
      reason: 'hangup',
      usage: { seconds: 61 },
    });
    sockets[0]!.close();
    await new Promise((r) => setTimeout(r, 400));
    expect(events.at(-1)).toMatchObject({ type: 'closed', seconds: 61 });
    expect(sockets).toHaveLength(1);
  });

  it('reconnects with backoff after an unexpected socket drop and de-dupes replayed events', async () => {
    const { p, sockets } = make();
    const events: ProviderEvent[] = [];
    await p.connect({ sessionId: 's', headers: {}, from: null, to: null }, (e) => events.push(e));
    sockets[0]!.push({ event_id: 'r1', type: 'session.output_transcript.delta', delta: 'One ' });
    sockets[0]!.close();
    await new Promise((r) => setTimeout(r, 500));
    expect(sockets).toHaveLength(2);
    sockets[1]!.push({ event_id: 'r1', type: 'session.output_transcript.delta', delta: 'One ' }); // replayed by the server
    sockets[1]!.push({ event_id: 'r2', type: 'session.output_transcript.delta', delta: 'two' });
    expect(events.filter((e) => e.type === 'transcript').map((e: any) => e.text)).toEqual([
      'One ',
      'two',
    ]);
  });

  it('reports a fatal error after reconnect attempts are exhausted', async () => {
    let n = 0;
    const sockets: FakeSocket[] = [];
    const p = new GptLiveProvider({
      apiKey: 'k',
      projectId: 'p',
      model: 'm',
      backendModel: 'b',
      sipHost: 'h',
      log: noopLogger,
      maxReconnects: 2,
      socketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        const first = n++ === 0;
        queueMicrotask(() => (first ? s.open() : s.fire('error', new Error('refused'))));
        return s;
      },
    });
    const events: ProviderEvent[] = [];
    await p.connect({ sessionId: 's', headers: {}, from: null, to: null }, (e) => events.push(e));
    sockets[0]!.close();
    await new Promise((r) => setTimeout(r, 1200));
    expect(events.at(-1)).toMatchObject({ type: 'error', fatal: true });
  });
});
