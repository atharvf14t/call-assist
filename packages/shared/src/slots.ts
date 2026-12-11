import { DateTime } from 'luxon';
import { DAY_KEYS, type BusinessHours, type Slot } from './types';

export interface BusyInterval {
  start: string; // ISO
  end: string; // ISO
}

export interface SlotParams {
  timezone: string;
  businessHours: BusinessHours;
  /** inclusive range start (any instant) */
  rangeStart: Date;
  /** exclusive range end */
  rangeEnd: Date;
  durationMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  busy: BusyInterval[];
  now?: Date;
  /** granularity of candidate start times */
  stepMinutes?: number;
}

function parseHm(hm: string): { h: number; m: number } {
  const [h, m] = hm.split(':').map(Number);
  return { h: h ?? 0, m: m ?? 0 };
}

/** Does [aStart, aEnd) overlap [bStart, bEnd)? Touching edges do not overlap. */
export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Every bookable slot in the range, sorted ascending. Pure + deterministic. */
export function computeSlots(p: SlotParams): Slot[] {
  const now = (p.now ?? new Date()).getTime();
  const earliest = now + p.minNoticeHours * 3_600_000;
  const step = p.stepMinutes ?? 30;
  const durMs = p.durationMinutes * 60_000;
  const bufMs = p.bufferMinutes * 60_000;
  const busy = p.busy.map((b) => ({
    s: new Date(b.start).getTime() - bufMs,
    e: new Date(b.end).getTime() + bufMs,
  }));
  const out: Slot[] = [];

  let day = DateTime.fromJSDate(p.rangeStart, { zone: p.timezone }).startOf('day');
  const lastDay = DateTime.fromJSDate(p.rangeEnd, { zone: p.timezone }).startOf('day');
  let guard = 0;
  while (day <= lastDay && guard++ < 62) {
    const key = DAY_KEYS[day.weekday - 1]!;
    for (const w of p.businessHours[key] ?? []) {
      const a = parseHm(w.start);
      const b = parseHm(w.end);
      const winStart = day.set({ hour: a.h, minute: a.m, second: 0, millisecond: 0 });
      const winEnd = day.set({ hour: b.h, minute: b.m, second: 0, millisecond: 0 });
      let cursor = winStart;
      while (cursor.plus({ minutes: p.durationMinutes }) <= winEnd) {
        const s = cursor.toMillis();
        const e = s + durMs;
        const inRange = s >= p.rangeStart.getTime() && s < p.rangeEnd.getTime();
        if (inRange && s >= earliest && !busy.some((x) => overlaps(s, e, x.s, x.e))) {
          out.push({
            starts_at: new Date(s).toISOString(),
            ends_at: new Date(e).toISOString(),
            label: formatSlotLabel(new Date(s), p.timezone),
          });
        }
        cursor = cursor.plus({ minutes: step });
      }
    }
    day = day.plus({ days: 1 }).startOf('day');
  }
  return out;
}

/**
 * Re-validate a specific start time (used by book_showing so a slot offered earlier cannot be
 * booked after it became unavailable).
 */
export function isSlotBookable(
  p: Omit<SlotParams, 'rangeStart' | 'rangeEnd'>,
  startsAt: Date,
): boolean {
  const slots = computeSlots({
    ...p,
    rangeStart: new Date(startsAt.getTime() - 1000),
    rangeEnd: new Date(startsAt.getTime() + 1000),
    stepMinutes: 1,
  });
  return slots.some((s) => new Date(s.starts_at).getTime() === startsAt.getTime());
}

/** Choose up to `n` slots spread across different days / times of day, so the caller hears real options. */
export function pickSpreadSlots(slots: Slot[], timezone: string, n = 3): Slot[] {
  if (slots.length <= n) return slots;
  const byDay = new Map<string, Slot[]>();
  for (const s of slots) {
    const k = DateTime.fromISO(s.starts_at, { zone: timezone }).toISODate()!;
    byDay.set(k, [...(byDay.get(k) ?? []), s]);
  }
  const days = [...byDay.values()];
  const picked: Slot[] = [];
  let i = 0;
  while (picked.length < n && days.length) {
    const d = days[i % days.length]!;
    // alternate morning / afternoon within the day
    const idx = picked.length % 2 === 0 ? 0 : Math.floor(d.length / 2);
    const cand = d[Math.min(idx, d.length - 1)]!;
    if (!picked.includes(cand)) picked.push(cand);
    i++;
    if (i > days.length * 4) break;
  }
  return picked.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

export function formatSlotLabel(d: Date, timezone: string): string {
  const dt = DateTime.fromJSDate(d, { zone: timezone });
  const today = DateTime.now().setZone(timezone).startOf('day');
  const diff = Math.round(dt.startOf('day').diff(today, 'days').days);
  const dayPart = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : dt.toFormat('cccc, LLLL d');
  return `${dayPart} at ${dt.toFormat('h:mm a')}`;
}

/** Parse a natural date-range argument from a tool call (ISO date or datetime). */
export function parseRangeInput(
  input: { from?: string; to?: string },
  timezone: string,
  now: Date = new Date(),
): { start: Date; end: Date } {
  const parse = (s: string | undefined, fallback: DateTime): DateTime => {
    if (!s) return fallback;
    const dt = DateTime.fromISO(s, { zone: timezone });
    return dt.isValid ? dt : fallback;
  };
  const base = DateTime.fromJSDate(now, { zone: timezone });
  const from = parse(input.from, base);
  const to = parse(input.to, from.plus({ days: 7 }));
  const end = input.to && !input.to.includes('T') ? to.endOf('day') : to;
  return {
    start: from.toJSDate(),
    end: end > from ? end.toJSDate() : from.plus({ days: 7 }).toJSDate(),
  };
}
