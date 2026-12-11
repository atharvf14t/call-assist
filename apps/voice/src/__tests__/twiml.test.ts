import { describe, expect, it } from 'vitest';
import * as t from '../twiml';

describe('twiml', () => {
  it('escapes XML in user-influenced text', () => {
    expect(t.say(`<b>"Tom & 'Jerry'"</b>`)).toBe(
      '<Say voice="Polly.Joanna-Neural">&lt;b&gt;&quot;Tom &amp; &apos;Jerry&apos;&quot;&lt;/b&gt;</Say>',
    );
  });

  it('builds a SIP dial with encoded headers, secure TLS, action and dual-channel recording', () => {
    const x = t.dialSip({
      sipUri: 'sip:proj_1@sip.api.openai.com;transport=tls',
      headers: { 'x-callsid': 'CA1', 'x-callid': 'a b&c' },
      actionUrl: 'https://v.test/twilio/dial-action',
      record: true,
      recordingCallbackUrl: 'https://v.test/twilio/recording?kind=call',
      callerId: '+15125550111',
      timeout: 13,
    });
    expect(x).toContain(
      '<Sip secure="true">sip:proj_1@sip.api.openai.com;transport=tls?x-callsid=CA1&amp;x-callid=a%20b%26c</Sip>',
    );
    expect(x).toContain('record="record-from-answer-dual"');
    expect(x).toContain('action="https://v.test/twilio/dial-action"');
    expect(x).toContain('timeout="13"');
    expect(x).toContain('recordingStatusCallback="https://v.test/twilio/recording?kind=call"');
  });

  it('omits recording attributes when recording is off', () => {
    const x = t.dialSip({
      sipUri: 'sip:p@h',
      headers: {},
      actionUrl: 'https://v.test/a',
      record: false,
      recordingCallbackUrl: 'https://v.test/r',
      timeout: 10,
    });
    expect(x).not.toContain('record');
    expect(x).toContain('<Sip secure="true">sip:p@h</Sip>');
  });

  it('wraps verbs in a Response and builds a voicemail record', () => {
    const vm = t.voicemail({
      prompt: 'Leave a message',
      actionUrl: 'https://v.test/done',
      recordingCallbackUrl: 'https://v.test/rec',
    });
    const x = t.response(vm);
    expect(x.startsWith('<?xml version="1.0" encoding="UTF-8"?><Response>')).toBe(true);
    expect(x).toContain('<Record maxLength="120" playBeep="true"');
    expect(t.dialNumber({ number: '+15125550142', timeout: 25 })).toBe(
      '<Dial timeout="25"><Number>+15125550142</Number></Dial>',
    );
  });
});
