alter table jobs
  add column if not exists work_life_balance text,
  add column if not exists job_vibe_check jsonb not null default '{}'::jsonb;

alter table job_enrichments
  add column if not exists work_life_balance text,
  add column if not exists job_vibe_check jsonb not null default '{}'::jsonb;

alter table opportunities
  add column if not exists job_vibe_check jsonb not null default '{}'::jsonb;

insert into trait_dimensions (
  key, label, description, category, polarity_low_label, polarity_high_label, is_active
) values (
  'work_life_balance',
  'Work-Life Balance',
  'How sustainable the role appears in terms of hours, urgency, travel, after-hours expectations, and always-on load.',
  'work_style',
  'less sustainable',
  'more sustainable',
  true
)
on conflict (key) do update set
  label = excluded.label,
  description = excluded.description,
  category = excluded.category,
  polarity_low_label = excluded.polarity_low_label,
  polarity_high_label = excluded.polarity_high_label,
  is_active = true,
  updated_at = now();
