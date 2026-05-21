create table if not exists job_ratings (
  opportunity_id uuid primary key references opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  provider text not null,
  suggested_action text not null,
  confidence numeric not null default 0.25 check (confidence >= 0 and confidence <= 1),
  reasoning text not null,
  positive_signals text[] not null default '{}',
  negative_signals text[] not null default '{}',
  questions_to_check text[] not null default '{}'
);

create table if not exists taste_memory (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  signal text not null,
  direction text not null check (direction in ('positive', 'negative', 'unclear')),
  evidence_count int not null default 1,
  confidence numeric not null default 0.35 check (confidence >= 0 and confidence <= 1),
  latest_evidence text,
  status text not null default 'active'
);

create unique index if not exists taste_memory_signal_direction_idx
  on taste_memory (signal, direction);

alter table job_ratings enable row level security;
alter table taste_memory enable row level security;

create policy "Allow prototype access to job ratings"
  on job_ratings for all
  using (true)
  with check (true);

create policy "Allow prototype access to taste memory"
  on taste_memory for all
  using (true)
  with check (true);

create or replace function upsert_taste_memory(
  p_signal text,
  p_direction text,
  p_confidence_delta numeric,
  p_latest_evidence text
)
returns void
language plpgsql
as $$
begin
  insert into taste_memory (signal, direction, evidence_count, confidence, latest_evidence, updated_at)
  values (p_signal, p_direction, 1, least(1, 0.35 + p_confidence_delta), p_latest_evidence, now())
  on conflict (signal, direction)
  do update set
    evidence_count = taste_memory.evidence_count + 1,
    confidence = least(1, taste_memory.confidence + p_confidence_delta),
    latest_evidence = excluded.latest_evidence,
    updated_at = now();
end;
$$;
