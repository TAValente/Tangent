alter table jobs
  add column if not exists candidate_qualifications_summary text;

alter table opportunities
  add column if not exists candidate_qualifications_summary text;

alter table job_enrichments
  add column if not exists candidate_qualifications_summary text;
