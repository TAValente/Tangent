drop index if exists opportunities_external_source_id_idx;

update opportunities
set external_source = 'manual',
    external_id = id::text
where external_source is null
   or external_id is null;

alter table opportunities
  alter column external_source set not null,
  alter column external_id set not null;

alter table opportunities
  add constraint opportunities_external_source_external_id_key
  unique (external_source, external_id);
