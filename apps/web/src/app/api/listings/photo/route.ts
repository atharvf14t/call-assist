import { NextResponse } from 'next/server';
import { uuid } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { createAdminClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
const MAX = 6 * 1024 * 1024;
const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Uploads a listing photo to the public `listing-photos` bucket (demo mode returns an inline data URL). */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File))
    return NextResponse.json({ error: 'No file provided' }, { status: 400 });
  const ext = TYPES[file.type];
  if (!ext) return NextResponse.json({ error: 'Use a JPG, PNG or WebP image.' }, { status: 415 });
  if (file.size > MAX)
    return NextResponse.json({ error: 'Image is larger than 6 MB.' }, { status: 413 });
  const bytes = Buffer.from(await file.arrayBuffer());

  const admin = ctx.mode === 'supabase' ? createAdminClient() : null;
  if (!admin) {
    if (file.size > 1.5 * 1024 * 1024)
      return NextResponse.json(
        { error: 'Demo mode keeps photos in memory; use an image under 1.5 MB.' },
        { status: 413 },
      );
    return NextResponse.json({ url: `data:${file.type};base64,${bytes.toString('base64')}` });
  }
  const path = `${ctx.org.id}/${uuid()}.${ext}`;
  const { error } = await admin.storage
    .from('listing-photos')
    .upload(path, bytes, { contentType: file.type, upsert: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    url: admin.storage.from('listing-photos').getPublicUrl(path).data.publicUrl,
  });
}
