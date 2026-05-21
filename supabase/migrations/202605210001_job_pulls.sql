create table if not exists job_pulls (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null default 'adzuna',
  role_targets text[] not null default '{}',
  location text,
  salary_min int,
  work_mode text not null default 'any',
  include_industries text[] not null default '{}',
  exclude_terms text[] not null default '{}',
  note text,
  page int not null default 1,
  limit_per_target int not null default 20,
  imported_count int not null default 0,
  rejected_count int not null default 0,
  criteria jsonb not null default '{}'::jsonb
);

create table if not exists job_pull_items (
  pull_id uuid not null references job_pulls(id) on delete cascade,
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (pull_id, opportunity_id)
);

alter table job_pulls enable row level security;
alter table job_pull_items enable row level security;

create policy "Allow prototype access to job pulls"
  on job_pulls for all
  using (true)
  with check (true);

create policy "Allow prototype access to job pull items"
  on job_pull_items for all
  using (true)
  with check (true);
