alter table opportunities
  add column if not exists external_source text,
  add column if not exists external_id text,
  add column if not exists location text,
  add column if not exists salary text,
  add column if not exists category text,
  add column if not exists job_type text,
  add column if not exists published_at timestamptz,
  add column if not exists last_reaction text,
  add column if not exists last_reaction_comment text,
  add column if not exists last_reacted_at timestamptz;

create unique index if not exists opportunities_external_source_id_idx
  on opportunities (external_source, external_id)
  where external_source is not null and external_id is not null;
