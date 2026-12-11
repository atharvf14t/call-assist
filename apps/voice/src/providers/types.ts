import type { ToolDef } from '@estate/shared';

/** An inbound call announced by the AI provider's webhook. */
export interface IncomingCall {
  /** Provider session / call id used for accept, reject, attach and hangup. */
  sessionId: string;
  /** SIP headers, names lower-cased. Untrusted caller metadata. */
  headers: Record<string, string>;
  from: string | null;
  to: string | null;
}

export interface SessionSetup {
  /** Speaking-style prompt for the voice model. */
  voiceInstructions: string;
  /** Business rules + tool policy for the reasoning backend (GPT-Live delegation). */
  backendInstructions: string;
  /** Voice + backend merged, for providers without delegation. */
  combinedInstructions: string;
  /** Exact opening line (AI disclosure, recording notice). */
  openingLine: string;
  voice: string;
  tools: ToolDef[];
}

/** Provider-neutral events. The call runtime only ever sees these. */
export type ProviderEvent =
  | { type: 'ready' }
  /** `complete` = a whole utterance (starts its own turn); otherwise `text` is an incremental delta to append. */
  | {
      type: 'transcript';
      role: 'assistant' | 'caller';
      text: string;
      startMs: number;
      complete?: boolean;
    }
  | { type: 'tool_call'; callId: string; name: string; args: string }
  | { type: 'usage'; seconds: number }
  | { type: 'closed'; reason: string; seconds: number | null }
  | { type: 'error'; message: string; fatal: boolean };

export interface ProviderConnection {
  /** Returns a tool result to the model and resumes it once all outstanding calls have results. */
  submitToolResult(callId: string, output: string): void;
  /** Steers the model mid-call (spoken or as silent context depending on provider). */
  sendInstruction(text: string): void;
  /** Politely closes the provider session. */
  close(): void;
}

/**
 * Everything provider-specific lives behind this interface. Swap GPT-Live for the OpenAI Realtime API (or another
 * SIP-capable voice stack) with VOICE_PROVIDER, without touching call handling.
 */
export interface VoiceProvider {
  readonly name: 'gpt-live' | 'openai-realtime';
  /** Webhook event types that mean "a call is arriving". */
  readonly incomingEventTypes: readonly string[];
  /** SIP URI Twilio should dial (without custom headers). */
  sipUri(): string;
  parseIncoming(event: unknown): IncomingCall | null;
  accept(call: IncomingCall, setup: SessionSetup, signal?: AbortSignal): Promise<void>;
  reject(call: IncomingCall, sipStatus: number): Promise<void>;
  /** Attaches the backend sideband and starts emitting events. Resolves once connected. */
  connect(call: IncomingCall, onEvent: (e: ProviderEvent) => void): Promise<ProviderConnection>;
  /** Ends the call from the provider side. */
  hangup(call: IncomingCall): Promise<void>;
}
