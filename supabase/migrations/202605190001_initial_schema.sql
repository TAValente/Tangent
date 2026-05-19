create extension if not exists pgcrypto;

create table if not exists opportunities (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  title text not null,
  company text,
  source_url text,
  raw_description text not null,
  normalized jsonb not null default '{}'::jsonb,
  summary text,
  recommended_action text,
  recommendation_reasoning text,
  assumptions text[] not null default '{}',
  interesting_signals text[] not null default '{}',
  caution_signals text[] not null default '{}'
);

create table if not exists opportunity_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  event_type text not null,
  value text,
  metadata jsonb not null default '{}'::jsonb
);

create table if not exists taste_hypotheses (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  hypothesis text not null,
  confidence numeric not null default 0.3 check (confidence >= 0 and confidence <= 1),
  evidence_count int not null default 1,
  status text not null default 'active'
);

alter table opportunities enable row level security;
alter table opportunity_events enable row level security;
alter table taste_hypotheses enable row level security;

create policy "Allow prototype access to opportunities"
  on opportunities for all
  using (true)
  with check (true);

create policy "Allow prototype access to opportunity events"
  on opportunity_events for all
  using (true)
  with check (true);

create policy "Allow prototype access to taste hypotheses"
  on taste_hypotheses for all
  using (true)
  with check (true);

