begin;

alter table public.seasons add column stage_format_pending boolean not null default false
  check (not stage_format_pending or stage_format = 'legacy');

-- Take a snapshot before any post-update resets. Receipts also cover legacy
-- seasons whose standings or results were removed before this migration.
update public.seasons s
   set stage_format_pending = true
 where s.stage_format = 'legacy' and s.finished_at is null
   and not exists (select 1 from public.standings t where t.season_id = s.id and t.initialized)
   and not exists (select 1 from public.stages r where r.season_id = s.id)
   and not exists (select 1 from public.stage_confirmations c where c.season_id = s.id);

create or replace function public.keep_season_stage_format()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.stage_format, new.stage_format_pending) is not distinct from
     (old.stage_format, old.stage_format_pending) then
    return new;
  end if;

  if old.stage_format = 'legacy' and old.stage_format_pending and old.finished_at is null
     and new.stage_format = 'sessions' and not new.stage_format_pending and new.finished_at is null
     and exists (
       select 1 from public.standings t
        where t.season_id = old.id and t.championship_id = old.championship_id and t.initialized
     )
     and not exists (select 1 from public.stages r where r.season_id = old.id) then
    return new;
  end if;

  raise exception 'Формат этапов определяется при создании сезона или первом открытии зачёта';
end;
$$;

drop trigger keep_season_stage_format on public.seasons;
create trigger keep_season_stage_format
  before update of stage_format, stage_format_pending on public.seasons
  for each row execute function public.keep_season_stage_format();

-- initialize_standings inserts the new table while holding the season lock.
-- The format transition and the initialized standings commit together.
create function public.upgrade_stage_format_on_standings_init()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.seasons
     set stage_format = 'sessions', stage_format_pending = false
   where id = new.season_id and championship_id = new.championship_id
     and stage_format_pending and finished_at is null;
  return new;
end;
$$;
revoke execute on function public.upgrade_stage_format_on_standings_init() from public, anon, authenticated;

create trigger upgrade_stage_format_on_standings_init
  after insert on public.standings
  for each row when (new.initialized)
  execute function public.upgrade_stage_format_on_standings_init();

commit;
