import { describe, expect, it } from 'vitest';
import {
  computeTwilioSignature,
  decryptSecret,
  encryptSecret,
  signStandardWebhook,
  validateTwilioSignature,
  verifyStandardWebhook,
} from '../security';

describe('Twilio signature', () => {
  // Official example from Twilio's docs (security page).
  const token = '12345';
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  const params = {
    CallSid: 'CA1234567890ABCDE',
    Caller: '+14158675310',
    Digits: '1234',
    From: '+14158675310',
    To: '+18005551212',
  };
  it('matches the documented algorithm', () => {
    expect(computeTwilioSignature(token, url, params)).toBe('GvWf1cFY/Q7PnoempGyD5oXAezc=');
  });
  it('accepts valid and rejects tampered or missing signatures', () => {
    const sig = computeTwilioSignature(token, url, params);
    expect(validateTwilioSignature(token, url, params, sig)).toBe(true);
    expect(validateTwilioSignature(token, url, { ...params, Digits: '9999' }, sig)).toBe(false);
    expect(validateTwilioSignature(token, url, params, undefined)).toBe(false);
    expect(validateTwilioSignature('wrong', url, params, sig)).toBe(false);
  });
});

describe('OpenAI (Standard Webhooks) signature', () => {
  const secret = 'whsec_' + Buffer.from('super-secret-key-1234567890').toString('base64');
  const body = JSON.stringify({ type: 'live.transport.incoming', data: { session_id: 'live_1' } });
  const now = 1_750_287_078;
  const headers = (sig: string, id = 'wh_1', ts = String(now)) => ({
    'webhook-id': id,
    'webhook-timestamp': ts,
    'webhook-signature': sig,
  });

  it('verifies a correct signature', () => {
    const sig = signStandardWebhook(secret, 'wh_1', now, body);
    expect(verifyStandardWebhook(secret, headers(sig), body, { nowSeconds: now })).toBe(true);
  });
  it('accepts when one of several signatures matches', () => {
    const sig = signStandardWebhook(secret, 'wh_1', now, body);
    expect(
      verifyStandardWebhook(secret, headers(`v1,AAAA ${sig}`), body, { nowSeconds: now }),
    ).toBe(true);
  });
  it('rejects a modified body, wrong secret, stale timestamp and missing headers', () => {
    const sig = signStandardWebhook(secret, 'wh_1', now, body);
    expect(verifyStandardWebhook(secret, headers(sig), body + ' ', { nowSeconds: now })).toBe(
      false,
    );
    expect(
      verifyStandardWebhook(
        'whsec_' + Buffer.from('other').toString('base64'),
        headers(sig),
        body,
        { nowSeconds: now },
      ),
    ).toBe(false);
    expect(verifyStandardWebhook(secret, headers(sig), body, { nowSeconds: now + 3600 })).toBe(
      false,
    );
    expect(verifyStandardWebhook(secret, {}, body, { nowSeconds: now })).toBe(false);
  });
});

describe('token encryption', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  it('round-trips and never stores plaintext', () => {
    const enc = encryptSecret('1//refresh-token', key);
    expect(enc).not.toContain('refresh-token');
    expect(decryptSecret(enc, key)).toBe('1//refresh-token');
  });
  it('fails with the wrong key or tampered payload', () => {
    const enc = encryptSecret('secret', key);
    expect(() => decryptSecret(enc, Buffer.alloc(32, 9).toString('base64'))).toThrow();
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
  });
  it('rejects keys that are not 32 bytes', () => {
    expect(() => encryptSecret('x', Buffer.alloc(8).toString('base64'))).toThrow(/32 bytes/);
  });
});
