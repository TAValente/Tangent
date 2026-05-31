create extension if not exists vector;

alter table company_sources drop constraint if exists company_sources_ats_type_check;
alter table company_sources
  add constraint company_sources_ats_type_check
  check (ats_type in ('greenhouse', 'lever', 'ashby', 'workday', 'serpapi_google_jobs', 'unknown'));

alter table jobs drop constraint if exists jobs_source_ats_check;
alter table jobs
  add constraint jobs_source_ats_check
  check (source_ats in ('greenhouse', 'lever', 'ashby', 'workday', 'serpapi_google_jobs', 'unknown'));

create table if not exists job_search_queries (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  query text not null,
  role text,
  location text,
  compensation_term text,
  status text not null default 'pending' check (status in ('pending', 'success', 'error', 'skipped')),
  run_count integer not null default 0,
  last_run_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, query)
);

create table if not exists job_raw_records (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  source_query text,
  source_url text,
  raw_json jsonb,
  raw_text text,
  fetched_at timestamptz not null default now(),
  scrape_status text not null default 'ok',
  error_message text,
  api_call_count integer not null default 1,
  page_number integer,
  created_at timestamptz not null default now()
);

create table if not exists job_embeddings (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  content_hash text not null,
  model text not null,
  embedding_vector vector,
  embedding_blob bytea,
  embedding_dimensions integer,
  created_at timestamptz not null default now(),
  unique (job_id, content_hash, model)
);

create index if not exists job_search_queries_source_status_idx
  on job_search_queries (source, status, last_run_at);

create index if not exists job_raw_records_source_fetched_idx
  on job_raw_records (source, fetched_at desc);

alter table job_search_queries enable row level security;
alter table job_raw_records enable row level security;
alter table job_embeddings enable row level security;

create policy "Allow prototype access to job search queries"
  on job_search_queries for all
  using (true)
  with check (true);

create policy "Allow prototype access to raw job records"
  on job_raw_records for all
  using (true)
  with check (true);

create policy "Allow prototype access to job embeddings canonical"
  on job_embeddings for all
  using (true)
  with check (true);
