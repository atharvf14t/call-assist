import type { AssistantSession } from '@estate/shared';

export type DemoEntry = { s: AssistantSession; orgId: string; at: number };

/** Tool state for in-browser voice demos, keyed by demo id (in-memory, per server process). */
export const demoSessions: Map<string, DemoEntry> = ((
  globalThis as unknown as { __estateVoiceDemo?: Map<string, DemoEntry> }
).__estateVoiceDemo ??= new Map());

export function sweepDemoSessions(maxAgeMs = 45 * 60_000): void {
  for (const [k, v] of demoSessions) if (Date.now() - v.at > maxAgeMs) demoSessions.delete(k);
}
