/** Minimal TwiML builders. Everything user-influenced goes through `esc`. */
export const esc = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export const response = (...verbs: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${verbs.join('')}</Response>`;
export const say = (text: string): string => `<Say voice="Polly.Joanna-Neural">${esc(text)}</Say>`;
export const hangup = (): string => '<Hangup/>';
export const reject = (reason: 'busy' | 'rejected' = 'rejected'): string =>
  `<Reject reason="${reason}"/>`;

export interface SipDialOptions {
  /** e.g. sip:proj_123@sip.api.openai.com;transport=tls */
  sipUri: string;
  /** Custom SIP headers (sent as x-… URI parameters). Values are URL-encoded. */
  headers: Record<string, string>;
  actionUrl: string;
  record: boolean;
  recordingCallbackUrl: string;
  callerId?: string;
  /** Seconds to wait for OpenAI to answer. */
  timeout: number;
}

/** Bridges the caller to GPT-Live over SIP/TLS with SRTP. Recording is dual-channel, started when the AI answers. */
export function dialSip(o: SipDialOptions): string {
  const qs = Object.entries(o.headers)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  const uri = qs ? `${o.sipUri}?${qs}` : o.sipUri;
  const attrs = [
    `answerOnBridge="true"`,
    `timeout="${o.timeout}"`,
    `action="${esc(o.actionUrl)}"`,
    `method="POST"`,
    o.callerId ? `callerId="${esc(o.callerId)}"` : '',
    o.record
      ? `record="record-from-answer-dual" recordingStatusCallback="${esc(o.recordingCallbackUrl)}" recordingStatusCallbackEvent="completed" recordingStatusCallbackMethod="POST"`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<Dial ${attrs}><Sip secure="true">${esc(uri)}</Sip></Dial>`;
}

export interface NumberDialOptions {
  number: string;
  callerId?: string;
  timeout?: number;
  actionUrl?: string;
}

export function dialNumber(o: NumberDialOptions): string {
  const attrs = [
    o.callerId ? `callerId="${esc(o.callerId)}"` : '',
    `timeout="${o.timeout ?? 25}"`,
    o.actionUrl ? `action="${esc(o.actionUrl)}" method="POST"` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<Dial ${attrs}><Number>${esc(o.number)}</Number></Dial>`;
}

export interface VoicemailOptions {
  prompt: string;
  actionUrl: string;
  recordingCallbackUrl: string;
  maxLength?: number;
}

export function voicemail(o: VoicemailOptions): string {
  return (
    say(o.prompt) +
    `<Record maxLength="${o.maxLength ?? 120}" playBeep="true" finishOnKey="#" action="${esc(o.actionUrl)}" method="POST" recordingStatusCallback="${esc(o.recordingCallbackUrl)}" recordingStatusCallbackEvent="completed" recordingStatusCallbackMethod="POST"/>`
  );
}
