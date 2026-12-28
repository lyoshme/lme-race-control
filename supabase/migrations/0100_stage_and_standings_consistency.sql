begin;

alter table public.standings
  add column generation uuid not null default gen_random_uuid();

-- Receipts survive stage deletion and standings reset. Only deleting the
-- season removes its receipts.
create table public.stage_confirmations (
  id uuid primary key,
  season_id uuid not null references public.seasons(id) on delete cascade,
  request jsonb not null
);
alter table public.stage_confirmations enable row level security;

-- A single lock works before initialization and after reset, when there is
-- no standings row to lock. All competition writes acquire it first.
create function public.lock_competition_season(p_champ uuid, p_season uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not public.has_championship_permission(p_champ, 'stages') then
    raise exception 'Недостаточно прав для управления этапами и таблицами';
  end if;

  perform 1 from public.seasons
    where id = p_season and championship_id = p_champ
    for update;
  if not found then
    raise exception 'Сезон не найден в этом чемпионате';
  end if;
end;
$$;

create function public.initialize_standings(
  p_champ uuid, p_season uuid, p_teams uuid[], p_drivers uuid[]
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_drivers jsonb;
  v_teams jsonb;
begin
  perform public.lock_competition_season(p_champ, p_season);

  if exists (select 1 from public.standings
     where championship_id = p_champ and season_id = p_season and initialized) then
    raise exception 'Таблицы уже инициализированы. Обновите страницу.';
  end if;
  if exists (select 1 from public.stages where season_id = p_season) then
    raise exception 'В сезоне уже есть этапы. Перед инициализацией нужна сверка истории.';
  end if;

  select jsonb_object_agg(id, 0) into v_teams
    from public.teams
    where championship_id = p_champ and season_id = p_season and id = any(p_teams);
  if (select count(*) from jsonb_object_keys(coalesce(v_teams, '{}'::jsonb))) <> cardinality(p_teams)
    or (select count(*) from public.drivers
        where championship_id = p_champ and season_id = p_season and id = any(p_drivers))
       <> cardinality(p_drivers)
    or p_teams is null or p_drivers is null then
    raise exception 'Состав сезона изменился. Обновите список участников.';
  end if;

  select jsonb_object_agg(id, jsonb_build_object('points', 0, 'wins', 0, 'podiums', 0))
    into v_drivers
    from public.drivers
    where championship_id = p_champ and season_id = p_season
      and (team_id = any(p_teams) or id = any(p_drivers));
  if v_drivers is null then
    raise exception 'Выберите хотя бы одного пилота или команду с пилотами';
  end if;

  -- Some early deployments can have an uninitialized placeholder row.
  delete from public.standings where championship_id = p_champ and season_id = p_season;
  insert into public.standings (
    championship_id, season_id, initialized, selected_team_ids, selected_driver_ids,
    driver_points, team_points
  ) values (p_champ, p_season, true, p_teams, to_jsonb(p_drivers), v_drivers, coalesce(v_teams, '{}'));
end;
$$;

create function public.reset_standings(
  p_champ uuid, p_season uuid, p_generation uuid, p_updated_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.lock_competition_season(p_champ, p_season);

  if not exists (
    select 1 from public.standings
    where championship_id = p_champ and season_id = p_season and initialized
      and generation = p_generation and updated_at = p_updated_at
  ) then
    raise exception 'Таблицы изменились. Проверьте историю этапов и повторите сброс.';
  end if;

  delete from public.stages where championship_id = p_champ and season_id = p_season;
  delete from public.standings where championship_id = p_champ and season_id = p_season;
end;
$$;

create function public.confirm_stage(
  p_champ uuid, p_season uuid, p_generation uuid, p_confirmation_id uuid,
  p_name text, p_track text, p_date date, p_type public.stage_type, p_scoring uuid,
  p_participants uuid[], p_results jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request jsonb;
  v_existing_request jsonb;
  v_scoring public.scoring_systems%rowtype;
  v_count int;
begin
  perform public.lock_competition_season(p_champ, p_season);
  if p_confirmation_id is null or not exists (
    select 1 from public.standings
    where championship_id = p_champ and season_id = p_season and initialized
      and generation = p_generation
  ) then
    raise exception 'Таблицы сезона изменились. Откройте мастер этапа заново.';
  end if;

  v_request := jsonb_build_object(
    'generation', p_generation, 'name', p_name, 'track', p_track, 'date', p_date,
    'type', p_type, 'scoring', p_scoring, 'participants', p_participants, 'results', p_results
  );
  select request into v_existing_request from public.stage_confirmations
    where id = p_confirmation_id and season_id = p_season;
  if found then
    if v_existing_request is distinct from v_request then
      raise exception 'Содержимое повторной отправки отличается от исходного этапа';
    end if;
    if not exists (select 1 from public.stages where id = p_confirmation_id) then
      raise exception 'Этот этап уже был удалён';
    end if;
    return p_confirmation_id;
  end if;

  if nullif(btrim(p_name), '') is null or nullif(btrim(p_track), '') is null
    or p_date is null or p_type is null then
    raise exception 'Укажите название, трассу, дату и тип этапа';
  end if;

  select * into v_scoring from public.scoring_systems
    where id = p_scoring and championship_id = p_champ and season_id = p_season
    for share;
  if not found then
    raise exception 'Система очков больше не доступна для этого сезона';
  end if;

  if jsonb_typeof(p_results) is distinct from 'array' then
    raise exception 'Укажите результаты этапа';
  end if;
  v_count := jsonb_array_length(p_results);
  if v_count = 0 or cardinality(p_participants) is distinct from v_count then
    raise exception 'Список участников не совпадает с результатами этапа';
  end if;

  -- Keep team assignments stable from validation through the stored result.
  perform 1 from public.drivers
    where championship_id = p_champ and season_id = p_season and id = any(p_participants)
    order by id for share;

  if exists (
    with results as (
      select * from jsonb_to_recordset(p_results) as result(
        "driverId" uuid, "teamId" uuid, position int, points numeric,
        pole boolean, "fastestLap" boolean
      )
    )
    select 1
      from results r
      left join public.drivers d on d.id = r."driverId"
        and d.championship_id = p_champ and d.season_id = p_season
      left join public.teams t on t.id = r."teamId"
        and t.championship_id = p_champ and t.season_id = p_season
      where d.id is null or (r."teamId" is not null and t.id is null)
        or r."teamId" is distinct from d.team_id
        or (r."driverId" = any(p_participants)) is not true
        or r.position is null or r.position not between 1 and v_count
        or r.points is distinct from (
          coalesce(v_scoring.points[r.position], 0)::numeric
          + case when r.pole then v_scoring.bonus_pole else 0 end
          + case when r."fastestLap" then v_scoring.bonus_fastest_lap else 0 end
        )
    union all
    select 1 from results
      having count(distinct "driverId") <> v_count or count(distinct position) <> v_count
        or count(*) filter (where pole) > 1 or count(*) filter (where "fastestLap") > 1
  ) then
    raise exception 'Состав, порядок финиша или очки изменились. Сверьте данные этапа.';
  end if;

  insert into public.stage_confirmations (id, season_id, request)
    values (p_confirmation_id, p_season, v_request);
  insert into public.stages (
    id, championship_id, season_id, name, track, stage_date, type, scoring_id, participant_ids, results
  ) values (
    p_confirmation_id, p_champ, p_season, p_name, p_track, p_date, p_type,
    p_scoring, p_participants, p_results
  );
  perform public.recalc_standings(p_champ, p_season);
  return p_confirmation_id;
end;
$$;

create function public.delete_stage(p_champ uuid, p_season uuid, p_stage uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.lock_competition_season(p_champ, p_season);

  delete from public.stages
    where id = p_stage and championship_id = p_champ and season_id = p_season;
  if found then
    perform public.recalc_standings(p_champ, p_season);
  end if;
end;
$$;

-- Older clients reset by calling single-stage deletion repeatedly. Retire
-- those write paths so cached clients fail before making a partial change.
drop function public.confirm_stage(uuid, uuid, text, text, date, public.stage_type, uuid, uuid[], jsonb);
drop function public.delete_stage(uuid);
drop policy "stages_write" on public.stages;
drop policy "standings_write" on public.standings;

revoke execute on function public.lock_competition_season(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.recalc_standings(uuid, uuid) from anon, authenticated;
revoke execute on function public.initialize_standings(uuid, uuid, uuid[], uuid[]) from public, anon;
revoke execute on function public.reset_standings(uuid, uuid, uuid, timestamptz) from public, anon;
revoke execute on function public.confirm_stage(uuid, uuid, uuid, uuid, text, text, date, public.stage_type, uuid, uuid[], jsonb) from public, anon;
revoke execute on function public.delete_stage(uuid, uuid, uuid) from public, anon;

grant execute on function public.initialize_standings(uuid, uuid, uuid[], uuid[]) to authenticated, service_role;
grant execute on function public.reset_standings(uuid, uuid, uuid, timestamptz) to authenticated, service_role;
grant execute on function public.confirm_stage(uuid, uuid, uuid, uuid, text, text, date, public.stage_type, uuid, uuid[], jsonb) to authenticated, service_role;
grant execute on function public.delete_stage(uuid, uuid, uuid) to authenticated, service_role;

commit;
