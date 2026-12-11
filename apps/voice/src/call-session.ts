import {
  executeTool,
  newCallState,
  processCompletedCall,
  recordCallEvent,
  repo,
  sleep,
  uuid,
  type AssistantConfig,
  type Call,
  type CallOutcome,
  type CallState,
  type Lead,
  type Logger,
  type Organization,
  type ToolContext,
  type TranscriptTurn,
} from '@estate/shared';
import type { AppContext } from './app-context';
import type { IncomingCall, ProviderConnection, ProviderEvent, VoiceProvider } from './providers';
import { dialNumber, response } from './twiml';

const TURN_IDLE_MS = 2500; // silence between deltas that ends a turn
const EMIT_THROTTLE_MS = 160; // live-feed update rate for a growing turn
const SILENCE_NUDGE_MS = 12_000;
const MAX_NUDGES = 2;
const MAX_CALL_MS = 25 * 60_000;
const RECORDING_WAIT_MS = 45_000;
const TOOL_TIMEOUT_MS = 20_000;

export interface CallRuntimeOptions {
  ctx: AppContext;
  provider: VoiceProvider;
  call: Call;
  incoming: IncomingCall;
  org: Organization;
  cfg: AssistantConfig;
  lead: Lead | null;
  /** Override timings in tests. */
  timing?: Partial<{
    turnIdleMs: number;
    silenceNudgeMs: number;
    maxCallMs: number;
    recordingWaitMs: number;
    emitThrottleMs: number;
    endCallGraceMs: number;
  }>;
}

interface Turn {
  id: string;
  role: 'assistant' | 'caller';
  text: string;
  startMs: number;
  lastUpdate: number;
  lastEmit: number;
  interrupted: boolean;
  finalised: boolean;
}

/** Live registry so the HTTP routes (transfer, recording) can reach an active call. */
export const activeCalls = new Map<string, CallRuntime>();

/**
 * Owns one call from "OpenAI accepted it" to "post-call analysis done". Provider-neutral: it only sees ProviderEvents.
 * Responsibilities: transcript coalescing → call_events, tool execution, silence/duration guards, transfer,
 * graceful end, finalisation and post-call processing.
 */
export class CallRuntime {
  readonly callId: string;
  readonly orgId: string;
  readonly state: CallState;
  private log: Logger;
  private conn: ProviderConnection | null = null;
  private turns: Turn[] = [];
  private transcript: TranscriptTurn[] = [];
  private t0 = Date.now();
  private lastActivity = Date.now();
  private nudges = 0;
  private toolsInFlight = 0;
  private ending = false;
  private finalised = false;
  private providerSeconds: number | null = null;
  private events: Promise<unknown> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  private recordingGate: { promise: Promise<void>; resolve: () => void };
  private doneResolve!: () => void;
  /** Resolves when finalisation + post-call have fully completed (used by tests and graceful shutdown). */
  readonly done: Promise<void> = new Promise((r) => (this.doneResolve = r));
  private T;

  constructor(private o: CallRuntimeOptions) {
    this.callId = o.call.id;
    this.orgId = o.org.id;
    this.state = newCallState(o.lead?.id ?? o.call.lead_id ?? null);
    this.log = o.ctx.log.child({
      callId: this.callId,
      orgId: this.orgId,
      sessionId: o.incoming.sessionId,
    });
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    this.recordingGate = { promise, resolve };
    this.T = {
      turnIdleMs: o.timing?.turnIdleMs ?? TURN_IDLE_MS,
      silenceNudgeMs: o.timing?.silenceNudgeMs ?? SILENCE_NUDGE_MS,
      maxCallMs: o.timing?.maxCallMs ?? MAX_CALL_MS,
      recordingWaitMs: o.timing?.recordingWaitMs ?? RECORDING_WAIT_MS,
      emitThrottleMs: o.timing?.emitThrottleMs ?? EMIT_THROTTLE_MS,
      endCallGraceMs: o.timing?.endCallGraceMs ?? 1500,
    };
  }

  // ───────────────────────── lifecycle
  /** Attach the sideband and begin handling events. Throws if the provider can't be reached (caller falls back). */
  async start(): Promise<void> {
    const { ctx, call, incoming, lead } = this.o;
    activeCalls.set(this.callId, this);
    this.t0 = Date.now();
    await ctx.store.update(
      'calls',
      { id: this.callId },
      { status: 'in_progress', openai_session_id: incoming.sessionId },
    );
    this.emit('call_started', {
      from: call.from_number,
      to: call.to_number,
      provider: this.o.provider.name,
    });
    this.emit('call_context', {
      returning_caller: Boolean(lead),
      lead_name: lead?.name ?? null,
      lead_id: lead?.id ?? null,
    });
    try {
      this.conn = await this.o.provider.connect(incoming, (e) => this.onProviderEvent(e));
    } catch (err) {
      activeCalls.delete(this.callId);
      this.clearTimers();
      throw err;
    }
    this.timers.push(
      setInterval(
        () => void this.watchdog(),
        Math.max(20, Math.min(2000, Math.floor(this.T.silenceNudgeMs / 3))),
      ),
      setTimeout(() => void this.endForReason('max_duration'), this.T.maxCallMs),
    );
    this.timers.forEach((t) => t.unref?.());
  }

  /** Called by the recording webhook once the file is stored (or has definitively failed). */
  recordingStored(): void {
    this.recordingGate.resolve();
  }

  /** Stop the call from our side (transfer, kill, cap). Safe to call repeatedly. */
  async hangup(): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    try {
      await this.o.provider.hangup(this.o.incoming);
    } catch (err) {
      this.log.warn({ err: String(err) }, 'provider hangup failed; ending the Twilio leg directly');
      const sid = this.o.call.twilio_call_sid;
      if (sid && this.o.ctx.twilio)
        await this.o.ctx.twilio
          .updateCall(sid, { status: 'completed' })
          .catch((e) => this.log.error({ err: String(e) }, 'twilio hangup failed'));
    }
    try {
      this.conn?.close();
    } catch {
      /* already closed */
    }
  }

  // ───────────────────────── provider events
  private onProviderEvent(e: ProviderEvent): void {
    switch (e.type) {
      case 'ready':
        this.lastActivity = Date.now();
        break;
      case 'transcript':
        this.onTranscript(e);
        break;
      case 'tool_call':
        void this.runTool(e.callId, e.name, e.args);
        break;
      case 'usage':
        this.providerSeconds = e.seconds;
        break;
      case 'error':
        this.emit('error', { message: e.message });
        if (e.fatal) void this.failAi(e.message);
        break;
      case 'closed':
        if (e.seconds != null) this.providerSeconds = e.seconds;
        void this.finalise(e.reason);
        break;
    }
  }

  // ───────────────────────── transcript
  private onTranscript(e: Extract<ProviderEvent, { type: 'transcript' }>): void {
    const now = Date.now();
    this.lastActivity = now;
    this.nudges = 0;
    let cur = this.turns[this.turns.length - 1];
    const startNew =
      !cur ||
      cur.finalised ||
      cur.role !== e.role ||
      e.complete ||
      now - cur.lastUpdate > this.T.turnIdleMs;
    if (startNew) {
      if (cur && !cur.finalised) {
        // Role switch while the assistant was still talking = the caller barged in.
        if (cur.role === 'assistant' && e.role === 'caller' && now - cur.lastUpdate < 1500)
          cur.interrupted = true;
        this.finaliseTurn(cur);
      }
      cur = {
        id: uuid(),
        role: e.role,
        text: '',
        startMs: Math.max(0, e.startMs || now - this.t0),
        lastUpdate: now,
        lastEmit: 0,
        interrupted: false,
        finalised: false,
      };
      this.turns.push(cur);
    }
    const t = cur!;
    t.text = e.complete ? e.text.trim() : t.text + e.text;
    t.lastUpdate = now;
    if (e.complete) return this.finaliseTurn(t);
    if (now - t.lastEmit >= this.T.emitThrottleMs) this.emitTurn(t, false);
    // Close the turn after a quiet moment so it becomes final without waiting for the next speaker.
    const stamp = t.lastUpdate;
    setTimeout(() => {
      if (!t.finalised && t.lastUpdate === stamp) this.finaliseTurn(t);
    }, this.T.turnIdleMs + 50).unref?.();
  }

  private emitTurn(t: Turn, final: boolean): void {
    t.lastEmit = Date.now();
    this.emit('transcript', {
      turn_id: t.id,
      role: t.role,
      text: t.text.trim(),
      final,
      t: t.startMs,
      ...(t.interrupted ? { interrupted: true } : {}),
    });
  }

  private finaliseTurn(t: Turn): void {
    if (t.finalised) return;
    t.finalised = true;
    t.text = t.text.trim();
    if (!t.text) return;
    this.transcript.push({ role: t.role, text: t.text, t: t.startMs });
    this.emitTurn(t, true);
    // Persist progressively so a crash never loses the conversation so far.
    void this.o.ctx.store
      .update('calls', { id: this.callId }, { transcript: [...this.transcript] })
      .catch((err) => this.log.warn({ err: String(err) }, 'transcript persist failed'));
  }

  // ───────────────────────── tools
  private toolContext(): ToolContext {
    const { ctx } = this.o;
    return {
      svc: ctx.app.svc,
      embedder: ctx.app.embedder,
      orgId: this.orgId,
      callId: this.callId,
      callerPhone: this.o.call.from_number,
      state: this.state,
      hooks: {
        event: (type, payload) => this.emit(type, payload),
        transfer: (reason, forwardTo) => this.transfer(reason, forwardTo),
        endCall: async (outcome: CallOutcome) => {
          this.state.outcome = outcome;
          void this.gracefulHangup();
        },
      },
    };
  }

  private async runTool(callId: string, name: string, rawArgs: string): Promise<void> {
    this.toolsInFlight++;
    this.lastActivity = Date.now();
    const started = Date.now();
    let args: unknown = {};
    let output: Record<string, unknown>;
    try {
      args = rawArgs ? JSON.parse(rawArgs) : {};
      output = await Promise.race([
        executeTool(this.toolContext(), name, args),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('tool timed out')), TOOL_TIMEOUT_MS).unref?.(),
        ),
      ]);
    } catch (err) {
      this.log.error({ tool: name, err: String(err) }, 'tool failed');
      output = {
        error:
          'The lookup failed. Apologise briefly and offer to take a message so the agent can follow up.',
      };
    } finally {
      this.toolsInFlight--;
    }
    const ms = Date.now() - started;
    // Tool handlers emit their own rich `tool` event; add one only when the call failed so the feed shows it.
    if ('error' in output)
      this.emit('tool', { name, args, ok: false, result: summarise(output), ms });
    this.log.debug({ tool: name, ms }, 'tool done');
    this.lastActivity = Date.now();
    this.conn?.submitToolResult(callId, JSON.stringify(output));
  }

  // ───────────────────────── transfer / end / failure
  private async transfer(reason: string, forwardTo: string): Promise<void> {
    const sid = this.o.call.twilio_call_sid;
    const twilio = this.o.ctx.twilio;
    if (!sid || !twilio) throw new Error('Twilio is not configured for transfers');
    const callerId = this.o.call.to_number ?? undefined;
    // Replacing the call's TwiML drops the SIP leg to OpenAI and rings the agent.
    await twilio.updateCall(sid, {
      twiml: response(dialNumber({ number: forwardTo, callerId, timeout: 25 })),
    });
    this.state.transferred = true;
    this.state.outcome = 'transferred';
    this.ending = true;
    this.emit('transfer', { reason, to: forwardTo });
  }

  /** Dashboard "Transfer now" button: move the live call to the agent's phone. */
  async manualTransfer(by: string): Promise<{ ok: boolean; message: string }> {
    if (this.ending || this.finalised) return { ok: false, message: 'Call is already ending' };
    const phone = await repo.phone(this.o.ctx.store, this.orgId);
    const forward = phone?.forward_to_number ?? this.o.org.owner_phone;
    if (!forward) return { ok: false, message: 'No forwarding number is configured' };
    try {
      await this.transfer(`Manual transfer by ${by}`, forward);
      return { ok: true, message: 'Transferring to the agent' };
    } catch (err) {
      this.log.error({ err: String(err) }, 'manual transfer failed');
      return { ok: false, message: 'Transfer failed' };
    }
  }

  /** Let the goodbye finish playing, then hang up. */
  private async gracefulHangup(): Promise<void> {
    if (this.ending) return;
    await sleep(this.T.endCallGraceMs);
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline && Date.now() - this.lastActivity < this.T.endCallGraceMs)
      await sleep(250);
    await this.hangup();
  }

  private async failAi(message: string): Promise<void> {
    if (this.ending) return;
    this.log.error({ message }, 'AI session failed; handing the caller to the agent');
    const row = await repo.call(this.o.ctx.store, this.callId);
    await this.o.ctx.store.update(
      'calls',
      { id: this.callId },
      {
        extracted_data: {
          ...(row?.extracted_data ?? {}),
          ai_failed: true,
          ai_error: message.slice(0, 300),
        },
      },
    );
    // Hanging up the SIP leg makes Twilio run <Dial action>, which forwards to the agent.
    await this.hangup();
  }

  private async endForReason(reason: string): Promise<void> {
    this.log.info({ reason }, 'ending call');
    this.emit('end_call', { reason });
    await this.hangup();
  }

  private async watchdog(): Promise<void> {
    if (this.ending || this.finalised || this.toolsInFlight > 0) return;
    const idle = Date.now() - this.lastActivity;
    if (idle < this.T.silenceNudgeMs) return;
    this.lastActivity = Date.now();
    if (this.nudges < MAX_NUDGES) {
      this.nudges++;
      this.emit('silence', { nudge: this.nudges });
      this.conn?.sendInstruction(
        this.nudges === 1
          ? 'The caller has gone quiet. Gently check whether they are still there.'
          : 'The caller is still silent. Say you will end the call unless they respond, and invite them to call back any time.',
      );
      return;
    }
    this.state.outcome ??= 'abandoned';
    await this.endForReason('silence');
  }

  // ───────────────────────── events
  emit(type: string, payload: Record<string, unknown>): void {
    // Serialised so Realtime/SSE consumers see events in order.
    this.events = this.events
      .then(() => recordCallEvent(this.o.ctx.app, this.orgId, this.callId, type, payload))
      .catch((err) => this.log.warn({ type, err: String(err) }, 'call event write failed'));
  }

  // ───────────────────────── finalise
  private clearTimers(): void {
    this.timers.forEach((t) => (clearInterval(t), clearTimeout(t)));
    this.timers = [];
  }

  private async finalise(reason: string): Promise<void> {
    if (this.finalised) return;
    this.finalised = true;
    this.ending = true;
    this.clearTimers();
    const { ctx } = this.o;
    for (const t of this.turns) this.finaliseTurn(t);
    try {
      const row = await repo.call(ctx.store, this.callId);
      const wallSeconds = Math.max(1, Math.round((Date.now() - this.t0) / 1000));
      const seconds = Math.max(1, Math.round(this.providerSeconds ?? wallSeconds));
      const aiFailed = Boolean(row?.extracted_data?.ai_failed);
      const hasCaller = this.transcript.some((t) => t.role === 'caller');
      const outcome: CallOutcome | null = this.state.outcome ?? (hasCaller ? null : 'abandoned');
      await ctx.store.update(
        'calls',
        { id: this.callId },
        {
          transcript: this.transcript,
          ended_at: new Date().toISOString(),
          duration_seconds: seconds,
          // The Twilio dial-action handler may already have marked this as forwarded.
          status:
            row?.status === 'forwarded'
              ? 'forwarded'
              : aiFailed && !hasCaller
                ? 'failed'
                : 'completed',
          outcome,
          lead_id: this.state.leadId,
        },
      );
      this.emit('call_ended', { duration_seconds: seconds, outcome, reason });
      await this.events;
      this.log.info({ seconds, outcome, reason }, 'call finalised');

      // The recording usually lands a few seconds after hangup; give it time so the analysis sees the final row.
      await Promise.race([this.recordingGate.promise, sleep(this.T.recordingWaitMs)]);
      const result = await processCompletedCall(ctx.app.postCallDeps, this.callId);
      this.emit('postcall_done', { status: result.status });
      await this.events;
    } catch (err) {
      this.log.error({ err: String(err) }, 'finalise failed');
    } finally {
      activeCalls.delete(this.callId);
      this.doneResolve();
    }
  }
}

function summarise(output: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(output);
  if (json.length <= 1200) return output;
  return { truncated: true, preview: json.slice(0, 1200) };
}
