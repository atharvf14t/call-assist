# EstateLine

A 24/7 AI phone receptionist for real estate agents. It answers inbound calls with a natural voice (OpenAI GPT-Live over Twilio),
qualifies buyers, answers property questions **only from the agent's own listings**, books showings on Google Calendar and
texts everyone a confirmation. Agents run everything from a Next.js dashboard. It is multi-tenant: every row is scoped by
`organization_id` and protected by Postgres RLS.

```
 Caller ──PSTN──► Twilio ──webhook──► apps/voice (Fastify)
                    │                     │  POST /twilio/voice → TwiML <Dial><Sip>
                    └──── SIP/TLS+SRTP ──►│  OpenAI GPT-Live  ──webhook──► POST /openai/webhook
                                          │        ▲   accept + sideband WebSocket (tools, transcript)
                                          ▼        │
                                  Supabase (Postgres + RLS, Realtime, Storage, pgvector)
                                          ▲
                              apps/web (Next.js dashboard) ── Live Calls, Leads, Listings, Showings, Analytics
```

## Repository layout

| Path                  | What it is                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/web`            | Next.js 16 App Router dashboard (Tailwind v4, Radix/shadcn-style UI, Recharts, dnd-kit)                      |
| `apps/voice`          | Node + Fastify voice server: Twilio webhooks, OpenAI GPT-Live session, tools, post-call, sweeper             |
| `packages/shared`     | Domain logic used by both: schema types, prompts, tools, slots, booking, post-call, usage, retention, stores |
| `supabase/migrations` | Schema, RLS policies, pgvector match function, storage buckets                                               |
| `scripts/seed.ts`     | Seeds a demo login, 3 organizations and listings into a real Supabase project                                |

## Quick start (demo mode, no accounts needed)

```bash
npm install
cp .env.example .env          # leave everything blank, or set FORCE_MOCK=true
npm run dev:web               # http://localhost:3000
```

With no keys the app runs on an in-memory seeded workspace and a rule-based assistant. Open **Simulator** and start a call:
the transcript streams on **Live Calls**, a showing is booked on the mock calendar, SMS/email go to a mock outbox, and the
lead appears with a summary and score. Nothing leaves your machine.

Useful scripts:

```bash
npm test            # all workspaces (vitest)
npm run typecheck
npm run lint
npm run build
npm run seed        # seed a real Supabase project (needs SUPABASE_* env)
```

## Going live: step by step

You need accounts for Supabase, Twilio, OpenAI (with GPT-Live access), Google Cloud and Resend. All variables are documented
in `.env.example` and validated with zod at startup. A bad or missing value stops the server with a list of every problem.

### 1. Supabase

1. Create a project. Enable the `vector` extension (the migration does `create extension if not exists vector`).
2. Run `supabase/migrations/0001_schema.sql` (SQL editor or `supabase db push`). It creates all tables, RLS, the
   `match_listings` function and the private `recordings` and public `listing-photos` buckets.
3. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.
   The service-role key is used **only** server-side (web server actions and the voice server). Never expose it.
4. Optional demo data: `npm run seed` creates `demo@estateline.app` (override with `DEMO_EMAIL`/`DEMO_PASSWORD`) as
   **agency_admin** of three demo organizations.
5. To make a real user an agency admin (the only role that can change minute caps and see per-call cost), change their
   membership role in SQL:
   `update public.memberships set role = 'agency_admin' where user_id = (select id from auth.users where email = 'you@agency.com');`
   Agency admins can act on every organization, so grant this sparingly. New signups become `owner` of their own organization.

### 2. Public URL for the voice server (local development)

Twilio and OpenAI must reach your machine over https:

```bash
npm run dev:voice                      # listens on :8080
cloudflared tunnel --url http://localhost:8080     # or: ngrok http 8080
```

Set `PUBLIC_VOICE_URL` to the **exact** https URL the tunnel prints (no trailing slash). Twilio signs the full URL, so a
mismatch here makes every webhook fail with 403. Also set `VOICE_SERVER_URL` (web → voice) and `WEB_APP_URL`.

### 3. OpenAI

1. Create an API key and note your **Project ID** (`proj_...`) → `OPENAI_API_KEY`, `OPENAI_PROJECT_ID`.
2. Project settings → Webhooks → add endpoint `PUBLIC_VOICE_URL/openai/webhook`, subscribe to the incoming-call event
   (`live.transport.incoming` for GPT-Live, `realtime.call.incoming` for the Realtime API) and copy the signing secret
   (`whsec_...`) → `OPENAI_WEBHOOK_SECRET`.
3. Models are env-driven: `LIVE_MODEL`, `LIVE_BACKEND_MODEL` (the reasoning model GPT-Live delegates tools to),
   `SUMMARY_MODEL` (post-call JSON analysis), `LIVE_VOICE` (default `marin`).
4. To use the OpenAI Realtime API instead of GPT-Live, set `VOICE_PROVIDER=openai-realtime` and `REALTIME_MODEL`. Nothing else
   changes: both sit behind the `VoiceProvider` interface in `apps/voice/src/providers`.

### 4. Twilio

1. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`. Buy a number in **Settings → Phone number** (or set it up by hand: Voice
   webhook `POST PUBLIC_VOICE_URL/twilio/voice`, status callback `PUBLIC_VOICE_URL/twilio/status`).
2. Insert the number into `phone_numbers` (the Settings page does this when you buy through it) with `forward_to_number`
   = the agent's mobile. That number is the fallback for outages, caps and "transfer to the agent".
3. Outbound SMS uses the organization's Twilio number (or `TWILIO_SMS_FROM`). In the US, register for A2P 10DLC before
   sending SMS at volume.

### 5. Google Calendar

Create an OAuth client (Web). Authorized redirect URI: `NEXT_PUBLIC_APP_URL/api/google/callback`. Enable the Google
Calendar API and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Generate `ENCRYPTION_KEY` (32 bytes, hex or base64):
`openssl rand -hex 32`. Refresh tokens are AES-256-GCM encrypted at rest. Scopes are `calendar.events` + `calendar.freebusy`
(not full calendar access). If Google revokes access the agent gets an in-app "Reconnect your Google Calendar" notice.

### 6. Email

`RESEND_API_KEY` and `EMAIL_FROM` (a verified sender). Without them email falls back to the in-app notification only.

### 7. Try it

Call the Twilio number. You should hear the AI disclosure (and the recording notice, if enabled), be qualified one
question at a time, hear accurate details about a seeded listing, be offered real open slots and book one. The call and
transcript stream on **Live Calls**. Afterwards: calendar event created, SMS to the caller, alert to the agent, and a lead
with summary, score and next action within about 30 seconds of hanging up.

## How a call flows

1. `POST /twilio/voice`: signature verified, call row created (idempotent on `CallSid`), admission decided
   (kill switch → cap → after-hours policy), TwiML returned: `<Dial><Sip>` to OpenAI with dual-channel recording.
2. OpenAI calls `POST /openai/webhook`: signature verified over the raw body, event id claimed (idempotent), 200 returned
   immediately; then the call is accepted with the prompt + tools and the sideband WebSocket is attached.
3. During the call, the runtime turns transcript deltas into `call_events` (what Live Calls streams), runs tools
   (`search_listings`, `get_listing_details`, `save_lead_info`, `get_available_slots`, `book_showing`, `log_open_question`,
   `transfer_to_agent`, `end_call`), enforces silence and max-duration guards, and handles transfers.
4. On hangup: transcript and recording are stored first, then structured analysis runs (summary, lead fields, hot/warm/cold
   score with reason, sentiment, open questions, next action), the lead is updated and the agent is notified.

**Reliability:** if OpenAI can't connect within `CONNECT_TIMEOUT_MS`, or the AI session breaks, the SIP leg ends and Twilio's
`<Dial action>` forwards the caller to the agent, then to voicemail. A sweeper re-runs post-call analysis for calls orphaned
by a restart. Reminder texts and the retention purge run in the same loop.

## Cost and compliance controls

- `monthly_minute_cap` (default 300) is editable **only by agency_admin** (enforced by a database trigger as well as the UI).
  The usage meter shows in Settings; the owner is alerted at 80% and 100%. At 100% **new** calls follow the org's fallback
  (forward or voicemail).
- `MAX_DAILY_SPEND_USD` is a global kill switch on estimated spend; when tripped, all calls forward to agents and the agency
  admin is alerted once. Per-call cost estimates are visible to agency_admin only. Rates are `RATE_*` env vars.
- AI disclosure is always spoken. The recording notice is on by default and configurable per organization, as is the
  retention period (`data_retention_days`, default 365): expired calls, transcripts, summaries, events and audio are purged
  every few hours. Leads, listings and showings are kept (they are the agent's CRM).
- No outbound calling in v1.

## Deployment

- **Voice server** needs a long-lived process with WebSockets: Railway, Fly.io, Render or a VM. Not serverless.
  `npm run build -w @estate/voice && npm run start -w @estate/voice`. Health check: `GET /health`. Run one instance first;
  live call state is in memory per process (the sweeper and idempotency are multi-instance safe, but a live call's
  WebSocket and transfer endpoint live on the instance that accepted it, so sticky routing is needed if you scale out).
  It drains live calls on `SIGTERM` for up to 25 seconds.
- **Web** deploys to Vercel (Pro recommended: the simulator runs in `after()` and benefits from a long `maxDuration`).
  Set the `NEXT_PUBLIC_*` variables at build time.
- **Supabase** Pro is recommended for Realtime connection limits, backups and pgvector performance.
- Production requires: `APP_ENV=production`, https `PUBLIC_VOICE_URL`, `TWILIO_AUTH_TOKEN`, `OPENAI_WEBHOOK_SECRET`,
  `INTERNAL_API_SECRET` (≥16 chars, shared by web and voice) and Supabase credentials. The server refuses to start without them.

## Assumptions

- Telephony is **Twilio → SIP → OpenAI** (the documented path) rather than a media-stream WebSocket bridge, so audio never
  passes through our server; latency is OpenAI's.
- One phone number per organization; one Google calendar per organization (the connecting account's primary calendar).
- Business hours, showing length, buffer and minimum notice are per organization; slots are computed in the org's timezone.
- Callers are identified by caller ID. A returning caller (same phone number) is greeted by name.
- Only English is handled; non-English callers are told so politely, a callback request is logged on their lead, and the call ends as `callback_needed`.
- Property facts come exclusively from tool data. Anything not in the data becomes an **open question** logged for the agent.
- Reminder SMS go out ~24 hours before a showing.
- Embeddings (`EMBEDDING_MODEL`) power semantic listing search on top of structured filters (pgvector).

## Known limitations and things to verify

- **Not yet exercised against live services in this repo's tests.** Everything external (Twilio, OpenAI, Google, Resend,
  Supabase) is covered by tests with fakes and signed-request fixtures, but a real end-to-end call needs your keys.
  The GPT-Live sideband event names (`session.output_transcript.delta`, `response.event`, …) are isolated in
  `apps/voice/src/providers/gpt-live.ts`; if OpenAI's wire format differs from the docs the file was written from, that is
  the only place to adjust. Same for `openai-realtime.ts`.
- The Twilio `<Sip secure="true">` attribute is used for TLS/SRTP; confirm it against current Twilio docs for your account.
- When the minute cap is reached, an in-progress call is **not** cut off; the cap applies to new calls.
- The Calls list loads the 500 most recent calls and filters in memory.
- Supabase-mode paths (Realtime feed, photo upload, invites, Google callback) are not covered by automated tests;
  demo mode and the domain logic are.

## Troubleshooting

| Symptom                                                  | Likely cause                                                                                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every Twilio webhook returns 403                         | `PUBLIC_VOICE_URL` doesn't exactly match the URL Twilio calls (scheme, host, path, no trailing slash, tunnel restarted) or wrong `TWILIO_AUTH_TOKEN` |
| OpenAI webhook returns 400                               | Wrong `OPENAI_WEBHOOK_SECRET`, or server clock off by more than 5 minutes                                                                            |
| Caller hears the agent's phone ringing instead of the AI | AI never connected: check logs for `could not start AI session` (bad key, wrong project id, model access); this is the designed fallback             |
| `incoming AI call matches no known Twilio call`          | The SIP headers `x-callsid`/`x-callid` were stripped; the server falls back to matching the freshest ringing call from the same number               |
| Live Calls stays empty                                   | Web and voice must share one Supabase project, and Realtime must be enabled for `call_events`                                                        |
| No recording / empty player                              | Check `/twilio/recording` is reachable and the `recordings` bucket exists                                                                            |
| "Reconnect your Google Calendar" notice                  | Refresh token revoked or expired; reconnect in Settings                                                                                              |
| Server exits at startup                                  | Read the message: it lists every missing or invalid environment variable                                                                             |

## Testing

`npm test` runs vitest in each workspace: slot/booking logic, double-booking races, tool behavior and prompt grounding,
usage caps and kill switch, retention, reminders, Google adapter, Twilio and OpenAI signature validation (valid, tampered,
missing, replayed), webhook idempotency, GPT-Live message mapping, and an end-to-end call runtime with a fake provider.
