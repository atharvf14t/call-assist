import WebSocket from 'ws';

export interface SocketLike {
  on(event: 'open', cb: () => void): unknown;
  on(event: 'message', cb: (data: WebSocket.RawData | string) => void): unknown;
  on(event: 'close', cb: (code: number) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
  send(data: string): void;
  close(): void;
  readonly readyState: number;
}
export type SocketFactory = (url: string, headers: Record<string, string>) => SocketLike;
export const defaultSocketFactory: SocketFactory = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 8000 }) as unknown as SocketLike;
export const WS_OPEN = 1;

export const toText = (d: WebSocket.RawData | string): string =>
  typeof d === 'string'
    ? d
    : Array.isArray(d)
      ? Buffer.concat(d).toString('utf8')
      : Buffer.from(d as ArrayBuffer).toString('utf8');

/** Bounded set for de-duplicating replayed sideband events by event_id. */
export class RecentIds {
  private ids = new Set<string>();
  constructor(private max = 500) {}
  /** Returns true if the id was already seen. */
  seen(id: string | undefined | null): boolean {
    if (!id) return false;
    if (this.ids.has(id)) return true;
    this.ids.add(id);
    if (this.ids.size > this.max) this.ids.delete(this.ids.values().next().value as string);
    return false;
  }
}
