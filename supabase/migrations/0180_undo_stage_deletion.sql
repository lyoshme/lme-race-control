begin;

create table public.stage_deletion_undo (
  id uuid primary key default gen_random_uuid(),
  season_id uuid not null references public.seasons(id) on delete cascade,
  generation uuid,
  snapshot jsonb not null,
  expires_at timestamptz not null default (clock_timestamp() + interval '2 minutes'),
  restored boolean not null default false
);
create index stage_deletion_undo_season_idx on public.stage_deletion_undo(season_id);
alter table public.stage_deletion_undo enable row level security;
revoke all on table public.stage_deletion_undo from public, anon, authenticated;

create function public.delete_stage_with_undo(p_champ uuid, p_season uuid, p_stage uuid, p_grouped boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_round jsonb;
  v_sessions jsonb;
  v_results jsonb;
  v_times jsonb;
  v_generation uuid;
  v_undo uuid;
begin
  perform public.lock_competition_season(p_champ, p_season);

  if p_grouped then
    select to_jsonb(r) into v_round from public.race_rounds r
      where r.id = p_stage and r.season_id = p_season and r.championship_id = p_champ;
    if not found then return null; end if;
    perform public.check_race_round_open(p_stage);
    select jsonb_agg(s) into v_sessions from public.race_sessions s where s.round_id = p_stage;
    select jsonb_agg(r) into v_results from public.stages r
      join public.race_sessions s on s.id = r.session_id where s.round_id = p_stage;
    select jsonb_agg(t) into v_times from public.session_lap_times t
      join public.stages r on t.stage_id = r.id
      join public.race_sessions s on s.id = r.session_id where s.round_id = p_stage;
  else
    select jsonb_agg(r) into v_results from public.stages r
      where r.id = p_stage and r.season_id = p_season and r.championship_id = p_champ and r.session_id is null;
    if v_results is null then return null; end if;
  end if;

  if exists (select 1 from jsonb_array_elements(v_results) as r(val) where (val->>'awards_points')::boolean) then
    select generation into v_generation from public.standings
      where season_id = p_season and championship_id = p_champ and initialized;
    if not found then raise exception 'Не удалось сохранить зачёт для отмены удаления'; end if;
  end if;

  delete from public.stage_deletion_undo where season_id = p_season and expires_at <= clock_timestamp();
  insert into public.stage_deletion_undo (season_id, generation, snapshot)
    values (p_season, v_generation, jsonb_build_object(
      'round', v_round, 'sessions', coalesce(v_sessions, '[]'::jsonb),
      'results', coalesce(v_results, '[]'::jsonb), 'times', coalesce(v_times, '[]'::jsonb)
    )) returning id into v_undo;

  if p_grouped then
    perform public.remove_race_item(p_champ, p_season, p_stage, 'round');
  else
    perform public.delete_stage(p_champ, p_season, p_stage);
  end if;
  return v_undo;
end;
$$;

create function public.undo_stage_deletion(p_champ uuid, p_season uuid, p_undo uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_undo public.stage_deletion_undo%rowtype;
  v_result public.stages%rowtype;
begin
  perform public.lock_competition_season(p_champ, p_season);
  select * into v_undo from public.stage_deletion_undo where id = p_undo and season_id = p_season;
  if not found or v_undo.expires_at <= clock_timestamp() then
    raise exception 'Время для отмены удаления истекло';
  end if;
  if v_undo.restored then return; end if;

  if v_undo.generation is not null and not exists (
    select 1 from public.standings
    where season_id = p_season and championship_id = p_champ and initialized and generation = v_undo.generation
  ) then
    raise exception 'Зачёт был сброшен. Восстановить этап нельзя';
  end if;

  if jsonb_typeof(v_undo.snapshot->'round') = 'object' then
    insert into public.race_rounds select * from jsonb_populate_record(null::public.race_rounds, v_undo.snapshot->'round');
    insert into public.race_sessions select * from jsonb_populate_recordset(null::public.race_sessions, v_undo.snapshot->'sessions');
  end if;

  for v_result in select * from jsonb_populate_recordset(null::public.stages, v_undo.snapshot->'results')
  loop
    -- A deleted scoring scheme cannot change points already awarded.
    if v_result.scoring_id is not null and not exists (
      select 1 from public.scoring_systems where id = v_result.scoring_id for key share
    ) then
      v_result.scoring_id := null;
    end if;
    insert into public.stages select v_result.*;
    -- The INSERT trigger snapshots current team eligibility for new results.
    -- A restored result must keep the original snapshot, including legacy rows.
    update public.stages set results = v_result.results where id = v_result.id and results is distinct from v_result.results;
  end loop;

  insert into public.session_lap_times
    select * from jsonb_populate_recordset(null::public.session_lap_times, v_undo.snapshot->'times');
  if v_undo.generation is not null then perform public.recalc_standings(p_champ, p_season); end if;

  update public.stage_deletion_undo set restored = true, snapshot = '{}'::jsonb where id = p_undo;
end;
$$;

revoke execute on function public.delete_stage_with_undo(uuid, uuid, uuid, boolean),
  public.undo_stage_deletion(uuid, uuid, uuid) from public, anon;
grant execute on function public.delete_stage_with_undo(uuid, uuid, uuid, boolean),
  public.undo_stage_deletion(uuid, uuid, uuid) to authenticated, service_role;

commit;
