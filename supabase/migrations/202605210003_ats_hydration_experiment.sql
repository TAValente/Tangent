create table if not exists company_sources (
  id uuid primary key default gen_random_uuid(),
  company_name text not null,
  normalized_company_name text not null,
  ats_type text not null check (ats_type in ('greenhouse', 'lever', 'ashby')),
  ats_slug text not null,
  careers_url text,
  verified boolean not null default true,
  last_verified_at timestamptz,
  last_ingested_at timestamptz,
  created_at timestamptz not null default now(),
  unique (normalized_company_name, ats_type, ats_slug)
);

create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  company_source_id uuid not null references company_sources(id) on delete cascade,
  external_job_id text not null,
  title text not null,
  company_name text not null,
  location text,
  department text,
  employment_type text,
  apply_url text,
  raw_html_description text,
  plain_text_description text,
  source_ats text not null check (source_ats in ('greenhouse', 'lever', 'ashby')),
  source_payload_json jsonb not null default '{}'::jsonb,
  discovered_from text,
  hydrated_at timestamptz not null default now(),
  active boolean not null default true,
  opportunity_id uuid references opportunities(id) on delete set null,
  unique (source_ats, external_job_id)
);

create table if not exists ats_ingestion_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null default 'adzuna',
  query text,
  location text,
  metrics jsonb not null default '{}'::jsonb
);

alter table company_sources enable row level security;
alter table jobs enable row level security;
alter table ats_ingestion_runs enable row level security;

create policy "Allow prototype access to company sources"
  on company_sources for all
  using (true)
  with check (true);

create policy "Allow prototype access to hydrated jobs"
  on jobs for all
  using (true)
  with check (true);

create policy "Allow prototype access to ats ingestion runs"
  on ats_ingestion_runs for all
  using (true)
  with check (true);

insert into company_sources (
  company_name,
  normalized_company_name,
  ats_type,
  ats_slug,
  careers_url,
  verified,
  last_verified_at
) values
  ('Airbnb', 'airbnb', 'greenhouse', 'airbnb', 'https://careers.airbnb.com/', true, now()),
  ('Anthropic', 'anthropic', 'greenhouse', 'anthropic', 'https://www.anthropic.com/careers', true, now()),
  ('Datadog', 'datadog', 'greenhouse', 'datadog', 'https://www.datadoghq.com/careers/', true, now()),
  ('Discord', 'discord', 'greenhouse', 'discord', 'https://discord.com/careers', true, now()),
  ('Figma', 'figma', 'greenhouse', 'figma', 'https://www.figma.com/careers/', true, now()),
  ('Lyft', 'lyft', 'greenhouse', 'lyft', 'https://www.lyft.com/careers', true, now()),
  ('Notion', 'notion', 'greenhouse', 'notion', 'https://www.notion.com/careers', true, now()),
  ('Reddit', 'reddit', 'greenhouse', 'reddit', 'https://www.redditinc.com/careers', true, now()),
  ('Stripe', 'stripe', 'greenhouse', 'stripe', 'https://stripe.com/jobs', true, now()),
  ('Twitch', 'twitch', 'greenhouse', 'twitch', 'https://www.twitch.tv/jobs', true, now()),
  ('Benchling', 'benchling', 'lever', 'benchling', 'https://www.benchling.com/careers', true, now()),
  ('Chime', 'chime', 'lever', 'chime', 'https://careers.chime.com/', true, now()),
  ('Gemini', 'gemini', 'lever', 'gemini', 'https://www.gemini.com/careers', true, now()),
  ('GitLab', 'gitlab', 'lever', 'gitlab', 'https://about.gitlab.com/jobs/', true, now()),
  ('Headspace', 'headspace', 'lever', 'headspace', 'https://www.headspace.com/careers', true, now()),
  ('Netflix', 'netflix', 'lever', 'netflix', 'https://jobs.netflix.com/', true, now()),
  ('Nuro', 'nuro', 'lever', 'nuro', 'https://www.nuro.ai/careers', true, now()),
  ('Ramp', 'ramp', 'lever', 'ramp', 'https://ramp.com/careers', true, now()),
  ('Scale AI', 'scale ai', 'lever', 'scaleai', 'https://www.scale.com/careers', true, now()),
  ('Zapier', 'zapier', 'lever', 'zapier', 'https://zapier.com/jobs', true, now()),
  ('Linear', 'linear', 'ashby', 'linear', 'https://linear.app/careers', true, now()),
  ('Mercury', 'mercury', 'ashby', 'mercury', 'https://mercury.com/jobs', true, now()),
  ('Modern Treasury', 'modern treasury', 'ashby', 'moderntreasury', 'https://www.moderntreasury.com/careers', true, now()),
  ('OpenPhone', 'openphone', 'ashby', 'openphone', 'https://www.openphone.com/careers', true, now()),
  ('Runway', 'runway', 'ashby', 'runway', 'https://runwayml.com/careers', true, now()),
  ('Vercel', 'vercel', 'ashby', 'vercel', 'https://vercel.com/careers', true, now())
on conflict (normalized_company_name, ats_type, ats_slug) do update set
  company_name = excluded.company_name,
  careers_url = excluded.careers_url,
  verified = excluded.verified,
  last_verified_at = excluded.last_verified_at;
