/**
 * Seeds a Supabase project with the demo workspace: 12 listings, 15 leads, 30 calls, 8 showings
 * plus two small client orgs for the agency switcher. Idempotent: safe to re-run.
 *
 *   npm run seed
 *
 * Requires SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY in .env.
 * Creates (or reuses) the demo login: DEMO_EMAIL / DEMO_PASSWORD (defaults below).
 */
import { createClient } from '@supabase/supabase-js';
import {
  applySeed,
  buildLiteOrgs,
  buildSeed,
  createLogger,
  listingEmbeddingText,
  MockEmbedder,
  OpenAIEmbedder,
  SupabaseStore,
  DEMO_ORG_ID,
} from '../packages/shared/src/index';

for (const f of ['.env', 'apps/web/.env.local', 'apps/web/.env']) {
  try {
    process.loadEnvFile(f);
  } catch {
    /* optional */
  }
}

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error(
    'Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY. Set them in .env, or just run the app in demo mode (no seed needed).',
  );
  process.exit(1);
}
const email = process.env.DEMO_EMAIL ?? 'demo@estateline.app';
const password = process.env.DEMO_PASSWORD ?? 'estateline-demo-1';

async function main() {
  const db = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const store = new SupabaseStore(db, { privileged: true });
  const log = createLogger({ app: 'seed' });

  // 1. demo user
  let userId: string | undefined;
  const created = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: 'Jordan Ellis' },
  });
  if (created.data.user) userId = created.data.user.id;
  else {
    const list = await db.auth.admin.listUsers({ perPage: 1000 });
    userId = list.data.users.find((u) => u.email === email)?.id;
  }
  if (!userId) throw new Error(`Could not create or find ${email}: ${created.error?.message}`);

  // 2. orgs + data
  const now = new Date();
  const seeds = [buildSeed(now, DEMO_ORG_ID), ...buildLiteOrgs(now)];
  const embedder =
    process.env.OPENAI_API_KEY && process.env.FORCE_MOCK !== 'true'
      ? new OpenAIEmbedder(
          process.env.OPENAI_API_KEY,
          process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
        )
      : new MockEmbedder();
  for (const s of seeds) {
    // Re-embed with whichever embedder this deployment actually uses so semantic search matches.
    for (const l of s.listings) l.embedding = await embedder.embed(listingEmbeddingText(l));
    await applySeed(store, s);
    const { error } = await db
      .from('memberships')
      .upsert(
        { user_id: userId, organization_id: s.organization.id, role: 'agency_admin' },
        { onConflict: 'user_id,organization_id' },
      );
    if (error) throw new Error(`membership: ${error.message}`);
    log.info(
      {
        org: s.organization.name,
        listings: s.listings.length,
        leads: s.leads.length,
        calls: s.calls.length,
        showings: s.showings.length,
      },
      'seeded',
    );
  }
  console.log(`\nDone. Sign in at /login with:\n  email:    ${email}\n  password: ${password}\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
