create table if not exists reaction_interpretations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  event_id uuid references opportunity_events(id) on delete cascade,
  reaction text not null,
  comment text,
  positive_signals text[] not null default '{}',
  negative_signals text[] not null default '{}',
  open_questions text[] not null default '{}',
  inferred_summary text not null,
  confidence numeric not null default 0.35 check (confidence >= 0 and confidence <= 1)
);

alter table reaction_interpretations enable row level security;

create policy "Allow prototype access to reaction interpretations"
  on reaction_interpretations for all
  using (true)
  with check (true);
