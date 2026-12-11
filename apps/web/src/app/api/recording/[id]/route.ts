import { NextResponse } from 'next/server';
import { repo } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { createAdminClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/** Streams the call recording (Supabase Storage signed URL redirect) or a generated placeholder tone in demo mode. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContextOrNull();
  if (!ctx) return new NextResponse('Unauthorized', { status: 401 });
  const call = await repo.call(ctx.store, id);
  if (!call || call.organization_id !== ctx.org.id)
    return new NextResponse('Not found', { status: 404 });
  const rec = call.recording_url;
  if (!rec) return new NextResponse('No recording for this call', { status: 404 });

  if (rec.startsWith('mock://')) return wav(Math.min(call.duration_seconds || 30, 120));
  if (rec.startsWith('storage://')) {
    const admin = createAdminClient();
    if (!admin) return new NextResponse('Storage not configured', { status: 500 });
    const path = rec.replace('storage://recordings/', '');
    const { data, error } = await admin.storage.from('recordings').createSignedUrl(path, 3600);
    if (error || !data) return new NextResponse('Recording unavailable', { status: 404 });
    return NextResponse.redirect(data.signedUrl);
  }
  return NextResponse.redirect(rec);
}

/** A quiet 8 kHz mono WAV with a soft tone burst each "turn" so the demo player has something to scrub. */
function wav(seconds: number): NextResponse {
  const rate = 8000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const gate = Math.sin(t * 1.3) > 0.2 ? 1 : 0;
    buf[44 + i] =
      128 + Math.round(gate * 5 * Math.sin(2 * Math.PI * (180 + 40 * Math.sin(t * 3)) * t));
  }
  return new NextResponse(buf, {
    headers: {
      'Content-Type': 'audio/wav',
      'Content-Length': String(buf.length),
      'Accept-Ranges': 'bytes',
    },
  });
}
