alter table jobs
  add column if not exists role_summary text,
  add column if not exists company_summary text,
  add column if not exists compensation_summary text,
  add column if not exists salary_type text not null default 'unknown',
  add column if not exists location_summary text;

alter table opportunities
  add column if not exists role_summary text,
  add column if not exists company_summary text,
  add column if not exists compensation_summary text,
  add column if not exists location_summary text,
  add column if not exists work_arrangement text,
  add column if not exists vector_vibe_check text,
  add column if not exists possible_concerns text;

create index if not exists jobs_card_readiness_idx
  on jobs (feed_ready, enriched_at)
  where role_summary is not null
    and company_summary is not null
    and compensation_summary is not null
    and location_summary is not null;
