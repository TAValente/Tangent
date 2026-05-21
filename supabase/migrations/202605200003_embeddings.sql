create extension if not exists vector;

create table if not exists opportunity_embeddings (
  opportunity_id uuid primary key references opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  model text not null,
  content_hash text not null,
  embedding vector(1536) not null
);

create table if not exists reaction_interpretation_embeddings (
  interpretation_id uuid primary key references reaction_interpretations(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  model text not null,
  content_hash text not null,
  embedding vector(1536) not null
);

alter table opportunity_embeddings enable row level security;
alter table reaction_interpretation_embeddings enable row level security;

create policy "Allow prototype access to opportunity embeddings"
  on opportunity_embeddings for all
  using (true)
  with check (true);

create policy "Allow prototype access to reaction interpretation embeddings"
  on reaction_interpretation_embeddings for all
  using (true)
  with check (true);
