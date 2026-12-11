-- EstateLine schema. Every tenant table carries organization_id and is protected by RLS.
create extension if not exists vector;
create extension if not exists pgcrypto;

-- ───────────────────────────── profiles / orgs / memberships
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  phone text,
  created_at timestamptz not null default now()
);

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  timezone text not null default 'America/New_York',
  business_hours jsonb not null default '{"mon":[{"start":"09:00","end":"18:00"}],"tue":[{"start":"09:00","end":"18:00"}],"wed":[{"start":"09:00","end":"18:00"}],"thu":[{"start":"09:00","end":"18:00"}],"fri":[{"start":"09:00","end":"18:00"}],"sat":[{"start":"10:00","end":"14:00"}],"sun":[]}',
  plan text not null default 'starter',
  estimated_deal_value numeric not null default 9000,
  conversion_rate numeric not null default 0.04,
  monthly_minute_cap integer not null default 300,
  cap_fallback text not null default 'forward' check (cap_fallback in ('forward','voicemail')),
  data_retention_days integer not null default 365,
  owner_phone text,
  owner_email text,
  onboarding_step integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.memberships (
  user_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  role text not null check (role in ('owner','member','agency_admin')),
  created_at timestamptz not null default now(),
  primary key (user_id, organization_id)
);
create index on public.memberships (organization_id);

create table public.phone_numbers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  e164 text not null unique,
  twilio_sid text,
  forward_to_number text,
  created_at timestamptz not null default now()
);
create index on public.phone_numbers (organization_id);

-- ───────────────────────────── listings
create table public.listings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  address text not null,
  neighborhood text,
  city text,
  price numeric not null,
  listing_type text not null default 'sale' check (listing_type in ('sale','rent')),
  property_type text not null default 'house',
  beds numeric,
  baths numeric,
  sqft integer,
  lot_size integer,
  year_built integer,
  hoa_fees numeric,
  parking text,
  pet_policy text,
  amenities text[] not null default '{}',
  description text,
  status text not null default 'active' check (status in ('active','pending','sold')),
  photos text[] not null default '{}',
  showing_instructions text,
  embedding vector(1536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.listings (organization_id, status);
create index listings_embedding_idx on public.listings using hnsw (embedding vector_cosine_ops);

-- ───────────────────────────── leads
create table public.leads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text,
  phone text,
  email text,
  intent text check (intent in ('buy','rent','sell','browsing')),
  budget_min numeric,
  budget_max numeric,
  timeline text,
  preferred_areas text[] not null default '{}',
  beds_needed numeric,
  financing_status text,
  has_agent boolean,
  notes text,
  score text check (score in ('hot','warm','cold')),
  score_reason text,
  stage text not null default 'new' check (stage in ('new','qualified','showing_booked','showing_done','negotiating','won','lost')),
  source text not null default 'phone',
  assigned_listing_ids uuid[] not null default '{}',
  is_spam boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.leads (organization_id, stage);
create index on public.leads (organization_id, phone);

create table public.lead_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete cascade,
  title text not null,
  due_at timestamptz,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

-- ───────────────────────────── calls
create table public.calls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  twilio_call_sid text unique,
  openai_session_id text,
  from_number text,
  to_number text,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  duration_seconds integer not null default 0,
  status text not null default 'in_progress' check (status in ('ringing','in_progress','completed','failed','forwarded','voicemail')),
  recording_url text,
  voicemail_url text,
  transcript jsonb not null default '[]',
  summary text,
  extracted_data jsonb not null default '{}',
  sentiment text check (sentiment in ('positive','neutral','negative')),
  outcome text check (outcome in ('showing_booked','info_provided','callback_needed','transferred','voicemail','abandoned')),
  after_hours boolean not null default false,
  agent_unavailable boolean not null default false,
  is_spam boolean not null default false,
  postcall_status text not null default 'pending' check (postcall_status in ('pending','processing','done','failed')),
  estimated_cost numeric,
  created_at timestamptz not null default now()
);
create index on public.calls (organization_id, started_at desc);
create index on public.calls (lead_id);

create table public.call_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  call_id uuid not null references public.calls(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}',
  ts timestamptz not null default now()
);
create index on public.call_events (call_id, ts);

-- ───────────────────────────── showings
create table public.showings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  listing_id uuid references public.listings(id) on delete set null,
  call_id uuid references public.calls(id) on delete set null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  google_event_id text,
  status text not null default 'scheduled' check (status in ('scheduled','completed','cancelled','no_show')),
  idempotency_key text,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.showings (organization_id, starts_at);
-- Prevent double booking: one live showing per org per start time, and idempotent retries.
create unique index showings_no_double_book on public.showings (organization_id, starts_at) where status = 'scheduled';
create unique index showings_idem on public.showings (organization_id, idempotency_key) where idempotency_key is not null;

-- ───────────────────────────── assistant config
create table public.assistant_configs (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  greeting text not null default 'Thanks for calling {{org_name}}.',
  ai_disclosure_text text not null default 'I''m an AI assistant for {{org_name}}.',
  recording_enabled boolean not null default true,
  recording_notice_text text not null default 'This call may be recorded to help the agent follow up.',
  voice text not null default 'marin',
  tone text not null default 'warm',
  qualification_questions text[] not null default '{}',
  faqs jsonb not null default '[]',
  business_hours_behavior text not null default 'full',
  transfer_rules jsonb not null default '{"allow_transfer":true,"transfer_during_hours_only":true,"hot_lead_transfer":false}',
  showing_duration_minutes integer not null default 30,
  buffer_minutes integer not null default 15,
  min_notice_hours integer not null default 2,
  after_hours_behavior text not null default 'ai_full' check (after_hours_behavior in ('ai_full','ai_message_only','forward')),
  updated_at timestamptz not null default now()
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  channel text not null check (channel in ('sms','email','in_app')),
  recipient text,
  subject text,
  body text not null,
  status text not null default 'sent',
  related_call_id uuid references public.calls(id) on delete set null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.notifications (organization_id, created_at desc);

create table public.calendar_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  provider text not null default 'google',
  account_email text,
  calendar_id text not null default 'primary',
  encrypted_refresh_token text not null,
  created_at timestamptz not null default now()
);

create table public.usage_monthly (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  month date not null,
  seconds_used integer not null default 0,
  calls_count integer not null default 0,
  cost_estimate numeric not null default 0,
  warned_80 boolean not null default false,
  cap_hit boolean not null default false,
  primary key (organization_id, month)
);

create table public.open_questions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  call_id uuid references public.calls(id) on delete cascade,
  listing_id uuid references public.listings(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  question text not null,
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);

-- Idempotency ledger for webhooks (Twilio / OpenAI / Resend). Service role only.
create table public.webhook_events (
  id text primary key,
  source text not null,
  created_at timestamptz not null default now()
);

create table public.daily_spend (
  day date primary key,
  usd numeric not null default 0,
  alerted boolean not null default false
);

-- ───────────────────────────── helper functions
create or replace function public.is_agency_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships where user_id = auth.uid() and role = 'agency_admin');
$$;

create or replace function public.has_org_access(org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_agency_admin()
      or exists (select 1 from public.memberships where user_id = auth.uid() and organization_id = org);
$$;

create or replace function public.is_org_owner(org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_agency_admin()
      or exists (select 1 from public.memberships where user_id = auth.uid() and organization_id = org and role = 'owner');
$$;

-- Estimated cost is visible to agency_admin only.
-- (A column REVOKE has no effect against a table-level GRANT, so revoke the table grant and
--  re-grant every column except estimated_cost. Add new calls columns to this grant list.)
revoke select on public.calls from authenticated, anon;
grant select (id, organization_id, lead_id, twilio_call_sid, openai_session_id, from_number, to_number,
  started_at, ended_at, duration_seconds, status, recording_url, voicemail_url, transcript, summary,
  extracted_data, sentiment, outcome, after_hours, agent_unavailable, is_spam, postcall_status, created_at)
  on public.calls to authenticated;
create or replace function public.call_costs(org uuid)
returns table (call_id uuid, estimated_cost numeric)
language sql stable security definer set search_path = public as $$
  select c.id, c.estimated_cost from public.calls c
  where c.organization_id = org and public.is_agency_admin();
$$;

-- Vector + filter search used by search_listings.
create or replace function public.match_listings(
  org uuid, query_embedding vector(1536), match_count int default 3,
  p_status text default 'active', p_listing_type text default null,
  p_min_price numeric default null, p_max_price numeric default null,
  p_min_beds numeric default null, p_city text default null, p_neighborhood text default null
) returns table (id uuid, similarity float)
language sql stable security invoker set search_path = public as $$
  select l.id, 1 - (l.embedding <=> query_embedding) as similarity
  from public.listings l
  where l.organization_id = org
    and (p_status is null or l.status = p_status)
    and (p_listing_type is null or l.listing_type = p_listing_type)
    and (p_min_price is null or l.price >= p_min_price)
    and (p_max_price is null or l.price <= p_max_price)
    and (p_min_beds is null or l.beds >= p_min_beds)
    and (p_city is null or l.city ilike p_city)
    and (p_neighborhood is null or l.neighborhood ilike '%' || p_neighborhood || '%')
    and l.embedding is not null
  order by l.embedding <=> query_embedding
  limit match_count;
$$;

-- Atomic usage accounting.
create or replace function public.add_usage(org uuid, p_month date, p_seconds int, p_cost numeric)
returns public.usage_monthly language plpgsql security definer set search_path = public as $$
declare r public.usage_monthly;
begin
  insert into public.usage_monthly (organization_id, month, seconds_used, calls_count, cost_estimate)
  values (org, p_month, p_seconds, 1, p_cost)
  on conflict (organization_id, month) do update
    set seconds_used = public.usage_monthly.seconds_used + excluded.seconds_used,
        calls_count = public.usage_monthly.calls_count + 1,
        cost_estimate = public.usage_monthly.cost_estimate + excluded.cost_estimate
  returning * into r;
  return r;
end $$;
revoke all on function public.add_usage from public, anon, authenticated;

create or replace function public.add_daily_spend(p_day date, p_usd numeric)
returns public.daily_spend language plpgsql security definer set search_path = public as $$
declare r public.daily_spend;
begin
  insert into public.daily_spend (day, usd) values (p_day, p_usd)
  on conflict (day) do update set usd = public.daily_spend.usd + excluded.usd
  returning * into r;
  return r;
end $$;
revoke all on function public.add_daily_spend from public, anon, authenticated;

-- ───────────────────────────── RLS
alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.phone_numbers enable row level security;
alter table public.listings enable row level security;
alter table public.leads enable row level security;
alter table public.lead_tasks enable row level security;
alter table public.calls enable row level security;
alter table public.call_events enable row level security;
alter table public.showings enable row level security;
alter table public.assistant_configs enable row level security;
alter table public.notifications enable row level security;
alter table public.calendar_connections enable row level security;
alter table public.usage_monthly enable row level security;
alter table public.open_questions enable row level security;
alter table public.webhook_events enable row level security;
alter table public.daily_spend enable row level security;

create policy profiles_self on public.profiles for all using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_admin_read on public.profiles for select using (public.is_agency_admin());

create policy org_read on public.organizations for select using (public.has_org_access(id));
create policy org_update on public.organizations for update using (public.is_org_owner(id)) with check (public.is_org_owner(id));
-- Org creation happens through the onboarding RPC below.

create policy memberships_read on public.memberships for select using (user_id = auth.uid() or public.has_org_access(organization_id));
create policy memberships_owner_write on public.memberships for all using (public.is_org_owner(organization_id)) with check (public.is_org_owner(organization_id) and role <> 'agency_admin');

-- Generic tenant policies
do $$
declare t text;
begin
  foreach t in array array['phone_numbers','listings','leads','lead_tasks','calls','call_events','showings','assistant_configs','notifications','usage_monthly','open_questions']
  loop
    execute format('create policy %I_select on public.%I for select using (public.has_org_access(organization_id))', t, t);
    execute format('create policy %I_insert on public.%I for insert with check (public.has_org_access(organization_id))', t, t);
    execute format('create policy %I_update on public.%I for update using (public.has_org_access(organization_id)) with check (public.has_org_access(organization_id))', t, t);
    execute format('create policy %I_delete on public.%I for delete using (public.has_org_access(organization_id))', t, t);
  end loop;
end $$;

-- usage_monthly / calls are written by the service role; members read only.
drop policy usage_monthly_insert on public.usage_monthly;
drop policy usage_monthly_update on public.usage_monthly;
drop policy usage_monthly_delete on public.usage_monthly;

-- Cap is editable by agency_admin only: enforced by trigger.
create or replace function public.guard_cap_edit() returns trigger language plpgsql as $$
begin
  if new.monthly_minute_cap is distinct from old.monthly_minute_cap
     and auth.uid() is not null and not public.is_agency_admin() then
    raise exception 'Only agency admins can change monthly_minute_cap';
  end if;
  return new;
end $$;
create trigger org_guard_cap before update on public.organizations for each row execute function public.guard_cap_edit();

-- Calendar connection: owners may read metadata but tokens are only usable by the service role.
create policy calconn_owner_select on public.calendar_connections for select using (public.is_org_owner(organization_id));
revoke select on public.calendar_connections from authenticated, anon;
grant select (id, organization_id, provider, account_email, calendar_id, created_at) on public.calendar_connections to authenticated;

-- Onboarding RPC: creates an org + owner membership + default config for the calling user.
create or replace function public.create_organization(p_name text, p_timezone text)
returns public.organizations language plpgsql security definer set search_path = public as $$
declare o public.organizations;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into public.organizations (name, timezone) values (p_name, p_timezone) returning * into o;
  insert into public.memberships (user_id, organization_id, role) values (auth.uid(), o.id, 'owner');
  insert into public.assistant_configs (organization_id) values (o.id);
  return o;
end $$;

-- Auto-create profile on signup.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name) values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email,'@',1)))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ───────────────────────────── realtime + storage
alter publication supabase_realtime add table public.call_events;
alter publication supabase_realtime add table public.calls;
alter publication supabase_realtime add table public.leads;

insert into storage.buckets (id, name, public) values ('recordings','recordings', false) on conflict do nothing;
insert into storage.buckets (id, name, public) values ('listing-photos','listing-photos', true) on conflict do nothing;

-- Recordings are stored under <org_id>/<call_id>.mp3; readable by org members.
create policy recordings_read on storage.objects for select
  using (bucket_id = 'recordings' and public.has_org_access(((storage.foldername(name))[1])::uuid));
create policy photos_write on storage.objects for insert
  with check (bucket_id = 'listing-photos' and public.has_org_access(((storage.foldername(name))[1])::uuid));
create policy photos_update on storage.objects for update
  using (bucket_id = 'listing-photos' and public.has_org_access(((storage.foldername(name))[1])::uuid));
create policy photos_delete on storage.objects for delete
  using (bucket_id = 'listing-photos' and public.has_org_access(((storage.foldername(name))[1])::uuid));
