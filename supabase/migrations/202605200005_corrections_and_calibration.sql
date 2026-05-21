create table if not exists interpretation_corrections (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  interpretation_id uuid not null references reaction_interpretations(id) on delete cascade,
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  correction text not null check (correction in ('accurate', 'wrong', 'too_strong', 'missing_signal')),
  note text
);

alter table interpretation_corrections enable row level security;

drop policy if exists "Local app can manage interpretation corrections" on interpretation_corrections;
create policy "Local app can manage interpretation corrections"
on interpretation_corrections
for all
using (true)
with check (true);

create index if not exists interpretation_corrections_interpretation_id_idx
on interpretation_corrections(interpretation_id);

create index if not exists interpretation_corrections_opportunity_id_idx
on interpretation_corrections(opportunity_id);

create table if not exists rating_calibrations (
  opportunity_id uuid primary key references opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  suggested_action text not null,
  actual_reaction text not null,
  calibration text not null check (calibration in ('matched', 'overestimated', 'underestimated', 'different')),
  provider text,
  rating_confidence numeric
);

alter table rating_calibrations enable row level security;

drop policy if exists "Local app can manage rating calibrations" on rating_calibrations;
create policy "Local app can manage rating calibrations"
on rating_calibrations
for all
using (true)
with check (true);
