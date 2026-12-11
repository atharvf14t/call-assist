import type { Call } from '@estate/shared';
import type { AppContext } from './app-context';

/**
 * Copies a Twilio recording into private Supabase Storage (so it outlives Twilio's retention and is served via signed
 * URLs) and returns the reference stored on the call row. Without Supabase the Twilio URL is kept as-is.
 */
export async function storeRecording(
  ctx: AppContext,
  call: Call,
  recordingUrl: string,
  kind: 'call' | 'voicemail',
): Promise<string> {
  if (!ctx.db || !ctx.twilio) return recordingUrl;
  const audio = await ctx.twilio.downloadRecording(recordingUrl);
  const path = `${call.organization_id}/${call.id}${kind === 'voicemail' ? '-voicemail' : ''}.mp3`;
  const { error } = await ctx.db.storage
    .from('recordings')
    .upload(path, audio, { contentType: 'audio/mpeg', upsert: true });
  if (error) throw new Error(`Recording upload failed: ${error.message}`);
  return `storage://recordings/${path}`;
}
