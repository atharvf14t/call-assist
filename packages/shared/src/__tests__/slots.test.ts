import { describe, expect, it } from 'vitest';
import { computeSlots, isSlotBookable, pickSpreadSlots } from '../slots';
import type { BusinessHours } from '../types';

const weekdays: BusinessHours = {
  mon: [{ start: '09:00', end: '17:00' }],
  tue: [{ start: '09:00', end: '17:00' }],
  wed: [{ start: '09:00', end: '17:00' }],
  thu: [{ start: '09:00', end: '17:00' }],
  fri: [{ start: '09:00', end: '17:00' }],
  sat: [],
  sun: [{ start: '09:00', end: '12:00' }],
};
const base = {
  timezone: 'America/New_York',
  businessHours: weekdays,
  durationMinutes: 30,
  bufferMinutes: 15,
  minNoticeHours: 2,
};

describe('computeSlots', () => {
  // Monday 2026-12-14 08:00 New York (EST, UTC-5) = 13:00Z
  const now = new Date('2026-12-14T13:00:00Z');
  const day = {
    rangeStart: new Date('2026-12-14T00:00:00-05:00'),
    rangeEnd: new Date('2026-12-14T23:59:00-05:00'),
  };

  it('respects minimum notice', () => {
    const slots = computeSlots({ ...base, ...day, busy: [], now });
    expect(slots[0]!.starts_at).toBe('2026-12-14T15:00:00.000Z'); // 10:00 local = now + 2h
  });

  it('never offers a slot that overlaps a busy interval, including the buffer on both sides', () => {
    const busy = [{ start: '2026-12-14T10:00:00-05:00', end: '2026-12-14T11:00:00-05:00' }];
    const slots = computeSlots({ ...base, ...day, busy, now });
    const starts = slots.map((s) => s.starts_at);
    // 10:00-11:00 busy + 15 min buffer => blocked window 09:45-11:15
    expect(starts).not.toContain('2026-12-14T15:00:00.000Z'); // 10:00
    expect(starts).not.toContain('2026-12-14T15:30:00.000Z'); // 10:30
    expect(starts).not.toContain('2026-12-14T16:00:00.000Z'); // 11:00 (ends 11:30, buffer to 11:15)
    expect(starts[0]).toBe('2026-12-14T16:30:00.000Z'); // 11:30 local
  });

  it('allows back-to-back showings only when buffer is zero', () => {
    const busy = [{ start: '2026-12-14T11:00:00-05:00', end: '2026-12-14T11:30:00-05:00' }];
    const withBuffer = computeSlots({ ...base, ...day, busy, now }).map((s) => s.starts_at);
    const noBuffer = computeSlots({ ...base, bufferMinutes: 0, ...day, busy, now }).map(
      (s) => s.starts_at,
    );
    expect(withBuffer).not.toContain('2026-12-14T16:30:00.000Z'); // 11:30
    expect(noBuffer).toContain('2026-12-14T16:30:00.000Z');
  });

  it('keeps every slot inside business hours in the organization timezone', () => {
    const slots = computeSlots({
      ...base,
      rangeStart: new Date('2026-12-14T00:00:00-05:00'),
      rangeEnd: new Date('2026-12-20T00:00:00-05:00'),
      busy: [],
      now,
    });
    for (const s of slots) {
      const local = new Date(s.starts_at).toLocaleString('en-US', {
        timeZone: 'America/New_York',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'short',
      });
      expect(local).not.toMatch(/^Sat/);
    }
    const last = slots.filter((s) => s.starts_at.startsWith('2026-12-14')).at(-1)!;
    expect(last.ends_at).toBe('2026-12-14T22:00:00.000Z'); // ends 17:00 local
  });

  it('handles daylight-saving transitions (US spring forward 2026-03-08)', () => {
    // Sunday 09:00 local is EDT (UTC-4) after the 2am jump => 13:00Z
    const slots = computeSlots({
      ...base,
      minNoticeHours: 0,
      rangeStart: new Date('2026-03-08T00:00:00-05:00'),
      rangeEnd: new Date('2026-03-08T23:00:00-04:00'),
      busy: [],
      now: new Date('2026-03-01T00:00:00Z'),
    });
    expect(slots[0]!.starts_at).toBe('2026-03-08T13:00:00.000Z');
    expect(slots.at(-1)!.ends_at).toBe('2026-03-08T16:00:00.000Z'); // 12:00 EDT
  });

  it('computes in the organization timezone, not the server timezone', () => {
    const tokyo = computeSlots({
      ...base,
      timezone: 'Asia/Tokyo',
      minNoticeHours: 0,
      rangeStart: new Date('2026-12-14T00:00:00+09:00'),
      rangeEnd: new Date('2026-12-14T23:00:00+09:00'),
      busy: [],
      now: new Date('2026-12-10T00:00:00Z'),
    });
    expect(tokyo[0]!.starts_at).toBe('2026-12-14T00:00:00.000Z'); // 09:00 JST
  });

  it('isSlotBookable rejects a taken slot and accepts a free one', () => {
    const busy = [{ start: '2026-12-14T12:00:00-05:00', end: '2026-12-14T13:00:00-05:00' }];
    const p = { ...base, busy, now };
    expect(isSlotBookable(p, new Date('2026-12-14T12:30:00-05:00'))).toBe(false);
    expect(isSlotBookable(p, new Date('2026-12-14T14:00:00-05:00'))).toBe(true);
    expect(isSlotBookable(p, new Date('2026-12-14T18:00:00-05:00'))).toBe(false); // after hours
  });

  it('pickSpreadSlots spans multiple days', () => {
    const slots = computeSlots({
      ...base,
      rangeStart: new Date('2026-12-14T00:00:00-05:00'),
      rangeEnd: new Date('2026-12-18T23:00:00-05:00'),
      busy: [],
      now,
    });
    const picked = pickSpreadSlots(slots, 'America/New_York', 3);
    expect(picked).toHaveLength(3);
    expect(new Set(picked.map((s) => s.starts_at.slice(0, 10))).size).toBeGreaterThan(1);
  });
});
