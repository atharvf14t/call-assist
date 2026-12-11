import { DateTime } from 'luxon';
import type { BusinessHours, DayKey } from './types';

export interface Logger {
  info(obj: Record<string, unknown> | string, msg?: string): void;
  warn(obj: Record<string, unknown> | string, msg?: string): void;
  error(obj: Record<string, unknown> | string, msg?: string): void;
  debug(obj: Record<string, unknown> | string, msg?: string): void;
  child(bindings: Record<string, unknown>): Logger;
}

/** Tiny structured JSON logger (one JSON object per line). */
export function createLogger(
  bindings: Record<string, unknown> = {},
  level: 'debug' | 'info' | 'warn' | 'error' = 'info',
): Logger {
  const order = { debug: 10, info: 20, warn: 30, error: 40 } as const;
  const emit =
    (lvl: keyof typeof order) => (obj: Record<string, unknown> | string, msg?: string) => {
      if (order[lvl] < order[level]) return;
      const base = typeof obj === 'string' ? { msg: obj } : { ...obj, ...(msg ? { msg } : {}) };
      const line = JSON.stringify({
        level: lvl,
        time: new Date().toISOString(),
        ...bindings,
        ...base,
      });
      (lvl === 'error' ? console.error : console.log)(line);
    };
  return {
    debug: emit('debug'),
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
    child: (b) => createLogger({ ...bindings, ...b }, level),
  };
}

export const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return noopLogger;
  },
};

export function uuid(): string {
  return globalThis.crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d+]/g, '');
  if (!digits) return null;
  if (digits.startsWith('+')) return digits;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

const DAY_BY_WEEKDAY: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']; // luxon: 1=Mon … 7=Sun

export function isWithinBusinessHours(
  hours: BusinessHours,
  timezone: string,
  at: Date = new Date(),
): boolean {
  const dt = DateTime.fromJSDate(at, { zone: timezone });
  const day = DAY_BY_WEEKDAY[dt.weekday - 1]!;
  const minutes = dt.hour * 60 + dt.minute;
  return (hours[day] ?? []).some((w) => {
    const [sh, sm] = w.start.split(':').map(Number);
    const [eh, em] = w.end.split(':').map(Number);
    return minutes >= sh! * 60 + sm! && minutes < eh! * 60 + em!;
  });
}

export function monthStart(date: Date = new Date()): string {
  return DateTime.fromJSDate(date, { zone: 'utc' }).startOf('month').toISODate()!;
}

export function dayKey(date: Date = new Date()): string {
  return DateTime.fromJSDate(date, { zone: 'utc' }).toISODate()!;
}

/** "one point two five million dollars" style price speech for the assistant. */
export function spokenPrice(n: number, listingType: 'sale' | 'rent' = 'sale'): string {
  if (listingType === 'rent') return `${spokenNumber(n)} dollars a month`;
  if (n >= 1_000_000) {
    const m = Math.round((n / 1_000_000) * 1000) / 1000;
    const [whole, frac] = String(m).split('.');
    const fracWords = frac
      ? ' point ' +
        frac
          .split('')
          .map((d) => ONES[Number(d)])
          .join(' ')
      : '';
    return `${spokenNumber(Number(whole))}${fracWords} million dollars`;
  }
  return `${spokenNumber(n)} dollars`;
}

function underThousand(n: number): string {
  if (n < 100) return twoDigits(n);
  const rest = n % 100;
  return `${ONES[Math.floor(n / 100)]} hundred${rest ? ' ' + twoDigits(rest) : ''}`;
}

export function spokenNumber(n: number): string {
  if (n < 1000) return underThousand(n);
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  return `${underThousand(thousands)} thousand${rest ? ' ' + underThousand(rest) : ''}`;
}

const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}

/** House numbers the way people say them: 42 → "forty-two", 1450 → "fourteen fifty", 1205 → "twelve oh five". */
export function spokenHouseNumber(n: number): string {
  if (n < 100) return twoDigits(n);
  if (n < 1000)
    return n % 100 === 0
      ? `${ONES[n / 100]} hundred`
      : `${ONES[Math.floor(n / 100)]} ${n % 100 < 10 ? 'oh ' : ''}${twoDigits(n % 100)}`;
  if (n % 1000 === 0) return `${ONES[n / 1000]} thousand`;
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  if (lo === 0) return `${twoDigits(hi)} hundred`;
  return `${twoDigits(hi)} ${lo < 10 ? 'oh ' : ''}${twoDigits(lo)}`;
}

export function spokenAddress(address: string): string {
  const m = address.match(/^(\d+)([A-Za-z]?)\s+(.*)$/);
  if (!m) return address;
  return `${spokenHouseNumber(Number(m[1]))}${m[2] ? ' ' + m[2] : ''} ${m[3]}`
    .replace(/\bSt\b\.?/g, 'Street')
    .replace(/\bAve\b\.?/g, 'Avenue')
    .replace(/\bBlvd\b\.?/g, 'Boulevard')
    .replace(/\bDr\b\.?/g, 'Drive')
    .replace(/\bRd\b\.?/g, 'Road')
    .replace(/\bLn\b\.?/g, 'Lane');
}

export function formatMoney(
  n: number | null | undefined,
  listingType: 'sale' | 'rent' = 'sale',
): string {
  if (n == null) return '—';
  const s = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
  return listingType === 'rent' ? `${s}/mo` : s;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
