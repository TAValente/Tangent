alter table calibration_batches
  add column if not exists methodology_summary text,
  add column if not exists batch_methodology_notes text,
  add column if not exists inventory_warnings jsonb not null default '[]'::jsonb,
  add column if not exists eligible_count integer not null default 0,
  add column if not exists finalist_count integer not null default 0,
  add column if not exists estimated_input_tokens integer,
  add column if not exists estimated_output_tokens integer,
  add column if not exists estimated_cost_usd numeric,
  add column if not exists hard_thresholds_respected boolean;

alter table calibration_batch_items
  add column if not exists taste_question text,
  add column if not exists contrast_pair_job_id uuid references jobs(id) on delete set null,
  add column if not exists threshold_check jsonb not null default '{}'::jsonb;

create table if not exists calibration_batch_finalists (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references calibration_batches(id) on delete cascade,
  user_key text not null default 'default',
  job_id uuid not null references jobs(id) on delete cascade,
  rank integer not null,
  finalist_reason text,
  finalist_metadata jsonb not null default '{}'::jsonb,
  selected boolean not null default false,
  rejection_reason text,
  created_at timestamptz not null default now(),
  unique (batch_id, job_id)
);

create table if not exists calibration_batch_feedback (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  batch_id uuid references calibration_batches(id) on delete set null,
  verdict text not null check (
    verdict in ('good_batch', 'too_random', 'too_repetitive', 'too_safe', 'too_unrealistic', 'wrong_constraints')
  ),
  comment text,
  created_at timestamptz not null default now()
);

alter table calibration_batch_finalists enable row level security;
alter table calibration_batch_feedback enable row level security;

create policy "Allow prototype access to calibration finalists"
  on calibration_batch_finalists for all
  using (true)
  with check (true);

create policy "Allow prototype access to calibration batch feedback"
  on calibration_batch_feedback for all
  using (true)
  with check (true);

create or replace view calibration_batch_jobs as
select
  cbi.*,
  cb.user_key,
  cb.method,
  cb.model,
  cb.prompt_version,
  cb.methodology_summary,
  cb.created_at as batch_created_at
from calibration_batch_items cbi
join calibration_batches cb on cb.id = cbi.batch_id;
