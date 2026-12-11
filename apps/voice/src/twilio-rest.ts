import { sleep } from '@estate/shared';

/** Tiny Twilio REST client (fetch). Only what the voice server needs. */
export class TwilioRest {
  constructor(
    private accountSid: string,
    private authToken: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private get auth(): string {
    return `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`;
  }

  /** Replaces the TwiML of a live call (used for transfers and forced hangups). */
  async updateCall(
    callSid: string,
    patch: { twiml?: string; status?: 'completed' },
  ): Promise<void> {
    const body = new URLSearchParams();
    if (patch.twiml) body.set('Twiml', patch.twiml);
    if (patch.status) body.set('Status', patch.status);
    const res = await this.fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Calls/${callSid}.json`,
      {
        method: 'POST',
        headers: { Authorization: this.auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok)
      throw new Error(
        `Twilio call update failed (${res.status}): ${(await res.text()).slice(0, 200)}`,
      );
  }

  /** Downloads a recording as MP3. Media can lag the status callback by a moment, so retry briefly. */
  async downloadRecording(recordingUrl: string): Promise<Buffer> {
    const url = recordingUrl.endsWith('.mp3') ? recordingUrl : `${recordingUrl}.mp3`;
    let lastErr = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await this.fetchImpl(url, {
        headers: { Authorization: this.auth },
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      lastErr = `${res.status}`;
      await sleep(500 * 2 ** attempt);
    }
    throw new Error(`Recording download failed (${lastErr})`);
  }
}
