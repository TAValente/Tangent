alter table reaction_interpretations
  add column if not exists provider text not null default 'heuristic';
