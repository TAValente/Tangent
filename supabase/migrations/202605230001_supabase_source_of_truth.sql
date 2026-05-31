create extension if not exists pgcrypto;

alter table jobs
  add column if not exists canonical_url text,
  add column if not exists salary_min integer,
  add column if not exists salary_max integer,
  add column if not exists salary_text text,
  add column if not exists compensation_confidence text not null default 'low',
  add column if not exists location_confidence text not null default 'low',
  add column if not exists seniority_score integer not null default 0,
  add column if not exists feed_candidate_score integer not null default 0,
  add column if not exists source_confidence text not null default 'low',
  add column if not exists work_arrangement text not null default 'unknown'
    check (work_arrangement in ('remote', 'hybrid', 'onsite', 'unknown')),
  add column if not exists work_arrangement_confidence text not null default 'low',
  add column if not exists remote_geo_scope text not null default 'unknown',
  add column if not exists role_family text,
  add column if not exists feed_ready boolean not null default false,
  add column if not exists parsed_at timestamptz,
  add column if not exists embedded_at timestamptz,
  add column if not exists enriched_at timestamptz,
  add column if not exists stale_at timestamptz,
  add column if not exists exclusion_reason text,
  add column if not exists canonical_identity_key text,
  add column if not exists raw_content_hash text,
  add column if not exists cleaned_content_hash text;

create index if not exists jobs_feed_ready_idx
  on jobs (feed_ready, feed_candidate_score desc);

create index if not exists jobs_threshold_idx
  on jobs (work_arrangement, salary_min, salary_max, seniority_score, role_family);

create unique index if not exists jobs_canonical_identity_key_idx
  on jobs (canonical_identity_key)
  where canonical_identity_key is not null;

create table if not exists user_target_profiles (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  profile_json jsonb not null,
  source text not null default 'user_input',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_key)
);

create table if not exists trait_dimensions (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  label text not null,
  description text,
  category text,
  polarity_low_label text,
  polarity_high_label text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists job_trait_scores (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  trait_dimension_id uuid not null references trait_dimensions(id) on delete cascade,
  score numeric not null check (score >= 0 and score <= 100),
  confidence numeric not null check (confidence >= 0 and confidence <= 100),
  evidence text,
  label_source text not null default 'deterministic',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (job_id, trait_dimension_id, label_source)
);

create table if not exists reaction_tags (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  label text not null,
  description text,
  sentiment text not null check (sentiment in ('positive', 'negative', 'neutral')),
  is_active boolean not null default true
);

create table if not exists job_reactions (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  job_id uuid not null references jobs(id) on delete cascade,
  opportunity_id uuid references opportunities(id) on delete set null,
  shown_at timestamptz,
  reacted_at timestamptz not null default now(),
  interest_score numeric check (interest_score >= 0 and interest_score <= 100),
  attainability_score numeric check (attainability_score >= 0 and attainability_score <= 100),
  verdict text not null check (verdict in ('skip', 'save', 'pursue', 'hide_similar', 'unsure')),
  freeform_comment text,
  reaction_time_seconds numeric,
  created_at timestamptz not null default now()
);

create table if not exists reaction_tag_links (
  id uuid primary key default gen_random_uuid(),
  reaction_id uuid not null references job_reactions(id) on delete cascade,
  reaction_tag_id uuid not null references reaction_tags(id) on delete cascade,
  unique (reaction_id, reaction_tag_id)
);

create table if not exists user_trait_preferences (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  trait_dimension_id uuid not null references trait_dimensions(id) on delete cascade,
  preference_score numeric not null check (preference_score >= 0 and preference_score <= 100),
  confidence numeric not null check (confidence >= 0 and confidence <= 100),
  evidence_summary text,
  counter_evidence_summary text,
  open_question text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_key, trait_dimension_id)
);

create table if not exists session_health_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  created_at timestamptz not null default now(),
  recent_jobs_shown integer not null default 0,
  recent_rejections integer not null default 0,
  recent_positive_reactions integer not null default 0,
  recent_unsure_reactions integer not null default 0,
  average_interest_score numeric,
  average_reaction_time_seconds numeric,
  frustration_signals text,
  health_score numeric not null check (health_score >= 0 and health_score <= 100),
  recommendation_mode text not null check (recommendation_mode in ('calibration', 'balanced', 'exploit', 'explore', 'trust_repair'))
);

create table if not exists recommendation_events (
  id uuid primary key default gen_random_uuid(),
  user_key text not null default 'default',
  job_id uuid not null references jobs(id) on delete cascade,
  opportunity_id uuid references opportunities(id) on delete set null,
  selected_at timestamptz not null default now(),
  selection_reason text,
  selection_mode text not null check (selection_mode in ('strong_fit', 'diagnostic_contrast', 'horizon_expansion', 'uncertainty_reduction', 'trust_repair', 'calibration_anchor')),
  predicted_fit_score numeric check (predicted_fit_score >= 0 and predicted_fit_score <= 100),
  predicted_information_gain numeric check (predicted_information_gain >= 0 and predicted_information_gain <= 100),
  predicted_trust_risk numeric check (predicted_trust_risk >= 0 and predicted_trust_risk <= 100),
  final_selection_score numeric check (final_selection_score >= 0 and final_selection_score <= 100),
  explanation text,
  calibration_test_dimension text,
  calibration_probe_type text,
  calibration_pair_key text
);

create table if not exists job_content_snapshots (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  raw_content_hash text not null,
  cleaned_content_hash text not null,
  raw_text text,
  cleaned_text text,
  source_url text,
  canonical_url text,
  captured_at timestamptz not null default now(),
  unique (job_id, cleaned_content_hash)
);

create table if not exists paid_compute_runs (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  content_hash text not null,
  compute_type text not null check (compute_type in ('embedding', 'jd_parse', 'jd_analysis', 'trait_label_llm_future')),
  model text not null,
  prompt_version text not null,
  input_token_estimate integer,
  output_token_estimate integer,
  estimated_cost_usd numeric,
  status text not null check (status in ('planned', 'success', 'error', 'skipped_cache_hit')),
  result_table text,
  result_id uuid,
  created_at timestamptz not null default now(),
  error_message text,
  unique (job_id, content_hash, compute_type, model, prompt_version, status)
);

create table if not exists job_enrichments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  content_hash text not null,
  model text not null,
  prompt_version text not null,
  role_summary text,
  company_summary text,
  compensation_summary text,
  location_summary text,
  remote_policy text,
  seniority text,
  function text,
  ownership_level text,
  role_scope text,
  why_interesting text,
  possible_concerns text,
  structured_json jsonb not null default '{}'::jsonb,
  confidence numeric,
  created_at timestamptz not null default now(),
  unique (job_id, content_hash, model, prompt_version)
);

alter table user_target_profiles enable row level security;
alter table trait_dimensions enable row level security;
alter table job_trait_scores enable row level security;
alter table reaction_tags enable row level security;
alter table job_reactions enable row level security;
alter table reaction_tag_links enable row level security;
alter table user_trait_preferences enable row level security;
alter table session_health_snapshots enable row level security;
alter table recommendation_events enable row level security;
alter table job_content_snapshots enable row level security;
alter table paid_compute_runs enable row level security;
alter table job_enrichments enable row level security;

create policy "Allow prototype access to user target profiles" on user_target_profiles for all using (true) with check (true);
create policy "Allow prototype access to trait dimensions canonical" on trait_dimensions for all using (true) with check (true);
create policy "Allow prototype access to job trait scores canonical" on job_trait_scores for all using (true) with check (true);
create policy "Allow prototype access to reaction tags canonical" on reaction_tags for all using (true) with check (true);
create policy "Allow prototype access to job reactions canonical" on job_reactions for all using (true) with check (true);
create policy "Allow prototype access to reaction tag links canonical" on reaction_tag_links for all using (true) with check (true);
create policy "Allow prototype access to user trait preferences canonical" on user_trait_preferences for all using (true) with check (true);
create policy "Allow prototype access to session health canonical" on session_health_snapshots for all using (true) with check (true);
create policy "Allow prototype access to recommendation events canonical" on recommendation_events for all using (true) with check (true);
create policy "Allow prototype access to job content snapshots canonical" on job_content_snapshots for all using (true) with check (true);
create policy "Allow prototype access to paid compute runs canonical" on paid_compute_runs for all using (true) with check (true);
create policy "Allow prototype access to job enrichments canonical" on job_enrichments for all using (true) with check (true);

insert into reaction_tags (key, label, description, sentiment) values
  ('high_ownership', 'High ownership', 'Large ownership or accountability signal', 'positive'),
  ('exciting_mission', 'Exciting mission', 'Mission or impact resonates', 'positive'),
  ('strong_upside', 'Strong upside', 'Compensation or career upside is strong', 'positive'),
  ('strategic_scope', 'Strategic scope', 'Broad strategy or company-level scope', 'positive'),
  ('operating_role', 'Operating role', 'Hands-on operating role', 'positive'),
  ('good_company_stage', 'Good company stage', 'Company stage feels appealing', 'positive'),
  ('high_autonomy', 'High autonomy', 'Autonomy looks high', 'positive'),
  ('credible_next_step', 'Credible next step', 'Looks attainable and relevant', 'positive'),
  ('aspirational_but_interesting', 'Aspirational but interesting', 'Stretch but worth exploring', 'positive'),
  ('strong_compensation', 'Strong compensation', 'Compensation signal is strong', 'positive'),
  ('too_corporate', 'Too corporate', 'Feels too corporate', 'negative'),
  ('too_narrow', 'Too narrow', 'Scope feels too narrow', 'negative'),
  ('too_advisory', 'Too advisory', 'Too much advising/consulting', 'negative'),
  ('too_execution_heavy', 'Too execution-heavy', 'Too execution-heavy', 'negative'),
  ('too_ambiguous', 'Too ambiguous', 'Too ambiguous or undefined', 'negative'),
  ('too_specialized', 'Too specialized', 'Requires narrow specialization', 'negative'),
  ('too_managerial', 'Too managerial', 'Too people-management heavy', 'negative'),
  ('low_ownership', 'Low ownership', 'Ownership looks low', 'negative'),
  ('weak_mission_fit', 'Weak mission fit', 'Mission does not resonate', 'negative'),
  ('not_attainable', 'Not attainable', 'Does not look attainable', 'negative'),
  ('boring', 'Boring', 'Low excitement', 'negative'),
  ('unclear_role', 'Unclear role', 'Role is unclear', 'negative'),
  ('bad_location', 'Bad location', 'Location is not workable', 'negative'),
  ('comp_unclear', 'Comp unclear', 'Compensation is unclear', 'negative'),
  ('low_trust_listing', 'Low-trust listing', 'Listing quality/source feels low-trust', 'negative')
on conflict (key) do update set
  label = excluded.label,
  description = excluded.description,
  sentiment = excluded.sentiment,
  is_active = true;
