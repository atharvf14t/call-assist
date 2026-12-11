import { DateTime } from 'luxon';

export function fmtDateTime(
  iso: string | null | undefined,
  tz: string,
  fmt = 'LLL d, h:mm a',
): string {
  if (!iso) return '—';
  return DateTime.fromISO(iso, { zone: tz }).toFormat(fmt);
}
export function fmtTime(iso: string, tz: string) {
  return DateTime.fromISO(iso, { zone: tz }).toFormat('h:mm a');
}
export function fmtDuration(s: number | null | undefined): string {
  if (!s) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}
export function fmtPhone(p: string | null | undefined): string {
  if (!p) return 'Unknown number';
  const m = p.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
}
export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export const money = (n: number | null | undefined, rent = false) =>
  n == null
    ? '—'
    : new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 0,
      }).format(n) + (rent ? '/mo' : '');
export const compactMoney = (n: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(n);
export const titleCase = (s: string) =>
  s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
