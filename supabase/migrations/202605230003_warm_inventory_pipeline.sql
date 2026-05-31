alter table jobs
  add column if not exists hydration_status text not null default 'pending',
  add column if not exists hydration_failure_reason text,
  add column if not exists hydrated_source_url text,
  add column if not exists cheap_filter_status text not null default 'pending',
  add column if not exists cheap_filter_score numeric,
  add column if not exists cheap_filter_reason text,
  add column if not exists enrichment_candidate_status text not null default 'pending',
  add column if not exists enrichment_candidate_score numeric,
  add column if not exists enrichment_candidate_reason text,
  add column if not exists normalized_locations jsonb not null default '[]'::jsonb,
  add column if not exists parsed_compensation_min integer,
  add column if not exists parsed_compensation_max integer,
  add column if not exists parsed_seniority text,
  add column if not exists parsed_function text,
  add column if not exists ownership_level text,
  add column if not exists role_scope text,
  add column if not exists strategy_vs_execution text,
  add column if not exists operating_vs_advisory text,
  add column if not exists management_scope text,
  add column if not exists technical_depth text,
  add column if not exists autonomy text,
  add column if not exists ambiguity text,
  add column if not exists why_interesting text,
  add column if not exists possible_concerns text,
  add column if not exists trust_flags jsonb not null default '[]'::jsonb,
  add column if not exists card_blurb text;

create index if not exists jobs_cheap_filter_idx
  on jobs (cheap_filter_status, cheap_filter_score desc);

create index if not exists jobs_enrichment_candidate_idx
  on jobs (enrichment_candidate_status, enrichment_candidate_score desc);

create index if not exists jobs_readiness_breakdown_idx
  on jobs (feed_ready, work_arrangement, role_family, parsed_seniority);

create table if not exists inventory_pipeline_runs (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  stage text not null,
  status text not null default 'running',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  metrics jsonb not null default '{}'::jsonb,
  error_message text
);

create table if not exists calibration_batches (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  target_profile jsonb not null default '{}'::jsonb,
  method text not null default 'deterministic',
  model text,
  prompt_version text,
  methodology text,
  candidate_count integer not null default 0,
  selected_count integer not null default 0,
  rejected_finalists jsonb not null default '[]'::jsonb,
  status text not null default 'success',
  created_at timestamptz not null default now()
);

create table if not exists calibration_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references calibration_batches(id) on delete cascade,
  job_id uuid not null references jobs(id) on delete cascade,
  recommendation_event_id uuid references recommendation_events(id) on delete set null,
  rank integer not null,
  selection_mode text not null,
  probed_dimensions jsonb not null default '[]'::jsonb,
  expected_reaction_hypothesis text,
  reason_selected text,
  predicted_fit_score numeric,
  predicted_information_gain numeric,
  predicted_trust_risk numeric,
  created_at timestamptz not null default now(),
  unique (batch_id, job_id)
);

alter table inventory_pipeline_runs enable row level security;
alter table calibration_batches enable row level security;
alter table calibration_batch_items enable row level security;

create policy "Allow prototype access to inventory pipeline runs"
  on inventory_pipeline_runs for all
  using (true)
  with check (true);

create policy "Allow prototype access to calibration batches"
  on calibration_batches for all
  using (true)
  with check (true);

create policy "Allow prototype access to calibration batch items"
  on calibration_batch_items for all
  using (true)
  with check (true);
