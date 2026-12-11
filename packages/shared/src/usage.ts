import { notifyAgent, type Services } from './integrations';
import { repo, type DataStore } from './store';
import type { AssistantConfig, Organization, UsageMonthly } from './types';
import { dayKey, isWithinBusinessHours, monthStart } from './util';

export interface Rates {
  telephonyPerMin: number;
  voicePerMin: number;
  analysisPerCall: number;
}

export interface CostBreakdown {
  telephony: number;
  voice: number;
  analysis: number;
  total: number;
}

export function ratesFromEnv(env: {
  RATE_TELEPHONY_PER_MIN: number;
  RATE_VOICE_PER_MIN: number;
  RATE_ANALYSIS_PER_CALL: number;
}): Rates {
  return {
    telephonyPerMin: env.RATE_TELEPHONY_PER_MIN,
    voicePerMin: env.RATE_VOICE_PER_MIN,
    analysisPerCall: env.RATE_ANALYSIS_PER_CALL,
  };
}

/** Telephony is billed per started minute; voice per second of session; analysis once per call. */
export function estimateCost(
  durationSeconds: number,
  rates: Rates,
  opts: { aiHandled?: boolean; analysed?: boolean } = {},
): CostBreakdown {
  const aiHandled = opts.aiHandled ?? true;
  const telephony = Math.ceil(Math.max(durationSeconds, 0) / 60) * rates.telephonyPerMin;
  const voice = aiHandled ? (Math.max(durationSeconds, 0) / 60) * rates.voicePerMin : 0;
  const analysis = (opts.analysed ?? aiHandled) ? rates.analysisPerCall : 0;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  return {
    telephony: round(telephony),
    voice: round(voice),
    analysis: round(analysis),
    total: round(telephony + voice + analysis),
  };
}

export type AdmissionMode = 'ai' | 'forward' | 'voicemail';
export interface Admission {
  mode: AdmissionMode;
  reason: 'ok' | 'kill_switch' | 'cap_reached' | 'after_hours_forward' | 'no_openai';
  usedSeconds: number;
  capSeconds: number;
}

export interface AdmissionInput {
  store: DataStore;
  org: Organization;
  cfg: AssistantConfig;
  maxDailySpendUsd: number;
  now?: Date;
}

/** Decide whether a new inbound call gets the AI, a forward to the agent, or voicemail. Pure policy over stored usage. */
export async function decideAdmission(i: AdmissionInput): Promise<Admission> {
  const now = i.now ?? new Date();
  const usage = await repo.usage(i.store, i.org.id, monthStart(now));
  const usedSeconds = usage?.seconds_used ?? 0;
  const capSeconds = i.org.monthly_minute_cap * 60;
  const spent = await i.store.getDailySpend(dayKey(now));
  if (spent >= i.maxDailySpendUsd)
    return { mode: 'forward', reason: 'kill_switch', usedSeconds, capSeconds };
  if (usedSeconds >= capSeconds)
    return { mode: i.org.cap_fallback, reason: 'cap_reached', usedSeconds, capSeconds };
  if (
    i.cfg.after_hours_behavior === 'forward' &&
    !isWithinBusinessHours(i.org.business_hours, i.org.timezone, now)
  )
    return { mode: 'forward', reason: 'after_hours_forward', usedSeconds, capSeconds };
  return { mode: 'ai', reason: 'ok', usedSeconds, capSeconds };
}

export interface UsageSnapshot {
  usedMinutes: number;
  capMinutes: number;
  percent: number;
  state: 'ok' | 'warning' | 'capped';
}

export function usageSnapshot(
  org: Pick<Organization, 'monthly_minute_cap'>,
  usage: Pick<UsageMonthly, 'seconds_used'> | null,
): UsageSnapshot {
  const usedMinutes = Math.round(((usage?.seconds_used ?? 0) / 60) * 10) / 10;
  const percent =
    org.monthly_minute_cap > 0
      ? Math.min(100, Math.round((usedMinutes / org.monthly_minute_cap) * 100))
      : 100;
  return {
    usedMinutes,
    capMinutes: org.monthly_minute_cap,
    percent,
    state: percent >= 100 ? 'capped' : percent >= 80 ? 'warning' : 'ok',
  };
}

export interface RecordUsageInput {
  svc: Services;
  org: Organization;
  durationSeconds: number;
  cost: CostBreakdown;
  maxDailySpendUsd: number;
  agencyAdmin?: { email?: string; phone?: string };
  callId?: string;
  now?: Date;
}

/** Add a finished call's usage; fire the 80% / 100% owner alerts and the daily-spend kill switch alert exactly once. */
export async function recordCallUsage(
  i: RecordUsageInput,
): Promise<{ usage: UsageMonthly; killSwitchTripped: boolean }> {
  const { svc, org } = i;
  const now = i.now ?? new Date();
  const month = monthStart(now);
  const usage = await svc.store.addUsage(org.id, month, i.durationSeconds, i.cost.total);
  const pct = usage.seconds_used / (org.monthly_minute_cap * 60);

  if (pct >= 1 && !usage.cap_hit) {
    await svc.store.update('usage_monthly', { organization_id: org.id, month }, { cap_hit: true });
    await notifyAgent(
      svc,
      org,
      'usage_cap_reached',
      'Monthly AI minutes used up',
      `You've used all ${org.monthly_minute_cap} AI minutes for this month. New calls will be ${org.cap_fallback === 'forward' ? 'forwarded to your phone' : 'sent to voicemail'} until the cap is raised or the month resets.`,
      i.callId,
    );
  } else if (pct >= 0.8 && !usage.warned_80) {
    await svc.store.update(
      'usage_monthly',
      { organization_id: org.id, month },
      { warned_80: true },
    );
    await notifyAgent(
      svc,
      org,
      'usage_80',
      "You've used 80% of your AI minutes",
      `${Math.round(usage.seconds_used / 60)} of ${org.monthly_minute_cap} minutes used this month.`,
      i.callId,
    );
  }

  const day = dayKey(now);
  const daily = await svc.store.addDailySpend(day, i.cost.total);
  let tripped = false;
  if (daily.usd >= i.maxDailySpendUsd) {
    tripped = true;
    if (!daily.alerted) {
      await svc.store.markDailySpendAlerted(day);
      const msg = `EstateLine kill switch: estimated spend today is $${daily.usd.toFixed(2)} (limit $${i.maxDailySpendUsd}). AI answering is OFF; calls are being forwarded to agents.`;
      if (i.agencyAdmin?.phone)
        await svc.sms
          .send(i.agencyAdmin.phone, msg)
          .catch((e) => svc.log.error({ err: String(e) }, 'admin sms failed'));
      if (i.agencyAdmin?.email)
        await svc.email
          .send(i.agencyAdmin.email, 'Daily spend limit reached', msg)
          .catch((e) => svc.log.error({ err: String(e) }, 'admin email failed'));
      svc.log.warn({ daily: daily.usd }, 'daily spend kill switch tripped');
    }
  }
  return { usage, killSwitchTripped: tripped };
}
