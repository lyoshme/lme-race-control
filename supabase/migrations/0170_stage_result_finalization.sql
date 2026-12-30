begin;

alter table public.race_rounds add column finalized_at timestamptz;
alter table public.race_sessions add column time_limit_minutes integer
  check (time_limit_minutes is null or (time_limit_minutes > 0 and type::text in ('practice', 'qualifying')));

create function public.check_race_round_open(p_round uuid)
returns void language plpgsql set search_path = public as $$
begin
  -- Parent season/championship deletions intentionally remove the entire archive.
  if exists (
    select 1 from public.race_rounds r
      join public.seasons s on s.id = r.season_id
      join public.championships c on c.id = r.championship_id
    where r.id = p_round and r.finalized_at is not null
  ) then
    raise exception 'Итоги этапа подведены. Изменения недоступны.';
  end if;
end;
$$;

create function public.protect_finalized_race_round()
returns trigger language plpgsql set search_path = public as $$
begin
  perform public.check_race_round_open(old.id);
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger protect_finalized_race_round before update or delete on public.race_rounds
  for each row when (old.finalized_at is not null)
  execute function public.protect_finalized_race_round();

create function public.protect_finalized_race_session()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op <> 'INSERT' then perform public.check_race_round_open(old.round_id); end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'INSERT' or new.round_id is distinct from old.round_id then
    perform public.check_race_round_open(new.round_id);
  end if;
  return new;
end;
$$;
create trigger protect_finalized_race_session before insert or update or delete on public.race_sessions
  for each row execute function public.protect_finalized_race_session();

create function public.protect_finalized_race_result()
returns trigger language plpgsql set search_path = public as $$
declare
  v_session uuid;
  v_round uuid;
begin
  v_session := case when tg_op = 'DELETE' then old.session_id else new.session_id end;
  if v_session is not null then
    select round_id into v_round from public.race_sessions where id = v_session;
    perform public.check_race_round_open(v_round);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger protect_finalized_race_result
  before insert or delete or update of results, awards_points, fastest_lap_ms on public.stages
  for each row execute function public.protect_finalized_race_result();

create function public.race_result_is_ordered_by_time(p_results jsonb, p_times jsonb)
returns boolean language sql immutable set search_path = public as $$
  select not exists (
    select 1 from (
      select r.position, row_number() over (
        order by (p_times ->> r."driverId")::int nulls last, r.position
      ) as timed_position
      from jsonb_to_recordset(p_results) as r("driverId" text, position int)
    ) ranked where position <> timed_position
  );
$$;

create function public.finalize_race_round(p_champ uuid, p_season uuid, p_round uuid, p_results uuid[])
returns timestamptz language plpgsql security definer set search_path = public as $$
declare
  v_finalized timestamptz;
  v_current uuid[];
begin
  perform public.lock_session_season(p_champ, p_season);

  select finalized_at into v_finalized from public.race_rounds
    where id = p_round and season_id = p_season and championship_id = p_champ;
  if not found then raise exception 'Этап удалён'; end if;
  if v_finalized is not null then return v_finalized; end if;

  select array_agg(r.id order by r.id) into v_current
    from public.stages r join public.race_sessions s on s.id = r.session_id
    where s.round_id = p_round;
  if v_current is null then raise exception 'Сначала сохраните результаты этапа'; end if;
  if v_current is distinct from (select array_agg(id order by id) from unnest(p_results) as item(id)) then
    raise exception 'Результаты изменились. Проверьте протоколы перед завершением этапа.';
  end if;

  if exists (
    select 1 from public.stages r join public.race_sessions s on s.id = r.session_id
    left join public.session_lap_times t on t.stage_id = r.id
    where s.round_id = p_round and s.time_limit_minutes is not null
      and not public.race_result_is_ordered_by_time(r.results, coalesce(t.times, '{}'::jsonb))
  ) then
    raise exception 'Откройте и пересохраните протоколы сессий с лимитом времени';
  end if;

  update public.race_rounds set finalized_at = clock_timestamp() where id = p_round
    returning finalized_at into v_finalized;
  return v_finalized;
end;
$$;

-- Optional parameters retain compatibility with clients that sent a first result
-- or updated the programme before time limits and editable results existed.
drop function public.save_race_session(uuid, uuid, uuid, uuid, text, public.stage_type, date, integer, boolean, boolean);
drop function public.confirm_race_session(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, jsonb, jsonb, uuid, integer);

create function public.save_race_session(
  p_champ uuid, p_season uuid, p_round uuid, p_id uuid, p_name text, p_type public.stage_type,
  p_date date, p_order integer, p_show_times boolean, p_create boolean, p_time_limit_minutes integer default -1
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_session public.race_sessions%rowtype;
  v_time_limit integer;
begin
  perform public.lock_session_season(p_champ, p_season);
  if not exists (
    select 1 from public.race_rounds where id = p_round and season_id = p_season and championship_id = p_champ
    and p_date between starts_on and coalesce(ends_on, starts_on)
  ) then
    raise exception 'Дата сессии должна входить в даты этапа';
  end if;
  if p_show_times and p_type::text not in ('practice', 'qualifying') then
    raise exception 'Показ времени по пилотам доступен для тренировок и квалификаций';
  end if;
  -- A cached client omits the duration. Its edits retain the stored value.
  v_time_limit := nullif(p_time_limit_minutes, -1);
  if p_create then
    insert into public.race_sessions(id, round_id, championship_id, season_id, name, type, session_date, sort_order, show_lap_times, time_limit_minutes)
      values (p_id, p_round, p_champ, p_season, btrim(p_name), p_type, p_date, p_order, p_show_times, v_time_limit)
      on conflict (id) do nothing;
    if not found and not exists (
      select 1 from public.race_sessions where id = p_id and round_id = p_round and season_id = p_season
        and (name, type, session_date, sort_order, show_lap_times) is not distinct from
            (btrim(p_name), p_type, p_date, p_order, p_show_times)
        and (p_time_limit_minutes = -1 or time_limit_minutes is not distinct from v_time_limit)
    ) then
      raise exception 'Эта сессия уже сохранена с другими параметрами';
    end if;
  else
    select * into v_session from public.race_sessions
      where id = p_id and round_id = p_round and season_id = p_season and championship_id = p_champ;
    if not found then raise exception 'Сессия удалена'; end if;
    if p_time_limit_minutes = -1 and p_type::text in ('practice', 'qualifying') then
      v_time_limit := v_session.time_limit_minutes;
    end if;
    if exists (select 1 from public.stages where session_id = p_id) and
       (v_session.type, v_session.session_date, v_session.sort_order, v_session.name)
         is distinct from (p_type, p_date, p_order, btrim(p_name)) then
      raise exception 'Для изменения программы сначала отмените результат сессии';
    end if;
    update public.race_sessions
       set name = btrim(p_name), type = p_type, session_date = p_date, sort_order = p_order,
           show_lap_times = p_show_times, time_limit_minutes = v_time_limit, updated_at = clock_timestamp()
     where id = p_id;
  end if;
end;
$$;

create function public.confirm_race_session(
  p_champ uuid, p_season uuid, p_session uuid, p_revision timestamptz,
  p_operation uuid, p_generation uuid, p_scoring uuid, p_results jsonb,
  p_times jsonb, p_grid_source uuid, p_fastest_lap_ms integer, p_expected_result uuid default null
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_session public.race_sessions%rowtype;
  v_previous public.stages%rowtype;
  v_track text;
  v_scoring public.scoring_systems%rowtype;
  v_request jsonb;
  v_existing_request jsonb;
  v_count int;
  v_drivers uuid[];
  v_results jsonb;
  v_is_race boolean;
  v_has_timing boolean;
  v_has_saved_grid boolean;
begin
  perform public.lock_session_season(p_champ, p_season);
  if p_operation is null then raise exception 'Не указан идентификатор подтверждения'; end if;

  v_request := jsonb_build_object(
    'session', p_session, 'revision', p_revision, 'generation', p_generation,
    'scoring', p_scoring, 'results', p_results, 'times', p_times,
    'gridSource', p_grid_source, 'fastestLapMs', p_fastest_lap_ms
  ) || case when p_expected_result is null then '{}'::jsonb
            else jsonb_build_object('previousResult', p_expected_result) end;
  select request into v_existing_request from public.stage_confirmations
    where id = p_operation and season_id = p_season;
  if found then
    if v_existing_request is distinct from v_request then
      raise exception 'Содержимое повторной отправки отличается от исходного';
    end if;
    if not exists (select 1 from public.stages where id = p_operation and session_id = p_session) then
      raise exception 'Этот результат уже был отменён';
    end if;
    return p_operation;
  end if;

  select * into v_session from public.race_sessions
    where id = p_session and season_id = p_season and championship_id = p_champ;
  if not found or v_session.updated_at is distinct from p_revision then
    raise exception 'Программа изменилась. Откройте мастер сессии заново';
  end if;
  perform public.check_race_round_open(v_session.round_id);
  select * into v_previous from public.stages where session_id = p_session;
  if v_previous.id is distinct from p_expected_result then
    if p_expected_result is null then
      raise exception 'Результат сессии уже подтверждён. Откройте его для редактирования.';
    end if;
    raise exception 'Результат изменился. Откройте свежий протокол.';
  end if;
  select track into strict v_track from public.race_rounds where id = v_session.round_id;
  v_is_race := v_session.type::text in ('race', 'sprint');
  v_has_timing := v_session.type::text in ('practice', 'qualifying');
  v_has_saved_grid := v_previous.grid_qualifying_id is null and exists (
    select 1 from jsonb_array_elements(v_previous.results) as entry(row)
    where row ->> 'startPosition' is not null
  );

  if (v_is_race and p_scoring is null) or (v_session.type::text = 'practice' and p_scoring is not null) then
    raise exception 'Выберите допустимый режим очков для этой сессии';
  end if;
  if p_scoring is not null then
    if not exists (
      select 1 from public.standings where championship_id = p_champ and season_id = p_season
      and initialized and generation = p_generation
    ) then
      raise exception 'Таблицы сезона изменились. Откройте мастер сессии заново';
    end if;
    select * into v_scoring from public.scoring_systems
      where id = p_scoring and championship_id = p_champ and season_id = p_season for share;
    if not found then raise exception 'Система очков больше не доступна для этого сезона'; end if;
  end if;

  if p_grid_source is not null and p_grid_source is distinct from v_previous.grid_qualifying_id
    and (not v_is_race or not exists (
    select 1 from public.race_sessions q join public.stages r on r.session_id = q.id
    where q.id = p_grid_source and q.round_id = v_session.round_id and q.type::text = 'qualifying'
      and (q.session_date, q.sort_order) < (v_session.session_date, v_session.sort_order)
  )) then
    raise exception 'Выберите предшествующую подтверждённую квалификацию этого этапа';
  end if;

  if jsonb_typeof(p_results) is distinct from 'array' or jsonb_typeof(p_times) is distinct from 'object' then
    raise exception 'Проверьте протокол и времена круга';
  end if;
  v_count := jsonb_array_length(p_results);
  if v_count = 0 then raise exception 'Добавьте участников сессии'; end if;
  select array_agg(r."driverId" order by r.position) into v_drivers
    from jsonb_to_recordset(p_results) as r("driverId" uuid, position int);

  perform 1 from public.drivers where championship_id = p_champ and season_id = p_season
    and id = any(v_drivers) order by id for share;

  if exists (
    with results as (
      select * from jsonb_to_recordset(p_results) as r(
        "driverId" uuid, "teamId" uuid, position int, points numeric,
        pole boolean, "fastestLap" boolean, "startPosition" int
      )
    )
    select 1 from results r
      left join public.drivers d on d.id = r."driverId" and d.championship_id = p_champ and d.season_id = p_season
      left join jsonb_to_recordset(coalesce(v_previous.results, '[]'::jsonb))
        as previous("driverId" uuid, "teamId" uuid) on previous."driverId" = r."driverId"
      where (d.id is null and previous."driverId" is null)
        or r."teamId" is distinct from (case when previous."driverId" is not null then previous."teamId" else d.team_id end)
        or r.position is null or r.position not between 1 and v_count
        or (r.pole and p_scoring is null) or (r."fastestLap" and not v_is_race)
        or (r."startPosition" is not null and (
          (p_grid_source is null and not v_has_saved_grid) or r."startPosition" < 1
        ))
        or r.points is distinct from (
          coalesce(v_scoring.points[r.position], 0)::numeric
          + case when r.pole then coalesce(v_scoring.bonus_pole, 0) else 0 end
          + case when r."fastestLap" then coalesce(v_scoring.bonus_fastest_lap, 0) else 0 end
        )
    union all
    select 1 from results having count(distinct "driverId") <> v_count or count(distinct position) <> v_count
      or count(distinct "startPosition") <> count("startPosition")
      or count(*) filter (where pole) > 1 or count(*) filter (where "fastestLap") > 1
      or (p_fastest_lap_ms is not null and (p_fastest_lap_ms <= 0 or count(*) filter (where "fastestLap") <> 1))
  ) then
    raise exception 'Проверьте состав, старт, порядок финиша, бонусы и очки';
  end if;

  if exists (
    select 1 from jsonb_each(p_times) t
    where not v_has_timing or (t.key::uuid = any(v_drivers)) is not true or t.key <> (t.key::uuid)::text
      or case when jsonb_typeof(t.value) = 'number' then
        t.value::numeric not between 1 and 2147483647 or t.value::numeric <> trunc(t.value::numeric)
        else true end
  ) then
    raise exception 'Проверьте времена круга участников';
  end if;

  if v_session.time_limit_minutes is not null
     and not public.race_result_is_ordered_by_time(p_results, p_times) then
    raise exception 'Места в сессии с лимитом определяются по времени лучшего круга';
  end if;

  -- Persist only the validated protocol fields. Individual times live behind timing RLS.
  select jsonb_agg(jsonb_strip_nulls(to_jsonb(r)) || jsonb_build_object('teamId', r."teamId") order by r.position)
    into v_results from jsonb_to_recordset(p_results) as r(
      "driverId" uuid, "teamId" uuid, position int, points numeric,
      pole boolean, "fastestLap" boolean, "startPosition" int
    );

  insert into public.stage_confirmations(id, season_id, request) values (p_operation, p_season, v_request);
  -- A replacement has a new operation ID. The expected ID prevents another
  -- editor's changes from being overwritten, and the old receipt stays valid
  -- as evidence that its request was previously applied.
  if v_previous.id is not null then
    delete from public.stages where id = v_previous.id;
  end if;
  insert into public.stages(
    id, championship_id, season_id, session_id, name, track, stage_date, type, scoring_id,
    awards_points, participant_ids, results, grid_qualifying_id, fastest_lap_ms
  ) values (
    p_operation, p_champ, p_season, p_session, v_session.name, v_track, v_session.session_date, v_session.type, p_scoring,
    p_scoring is not null, v_drivers, v_results, p_grid_source, p_fastest_lap_ms
  );
  if p_times <> '{}'::jsonb then
    insert into public.session_lap_times(stage_id, times) values (p_operation, p_times);
  end if;
  if p_scoring is not null or v_previous.awards_points then
    perform public.recalc_standings(p_champ, p_season);
  end if;
  return p_operation;
end;
$$;

revoke execute on function
  public.finalize_race_round(uuid, uuid, uuid, uuid[]),
  public.save_race_session(uuid, uuid, uuid, uuid, text, public.stage_type, date, integer, boolean, boolean, integer),
  public.confirm_race_session(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, jsonb, jsonb, uuid, integer, uuid)
  from public, anon;
grant execute on function
  public.finalize_race_round(uuid, uuid, uuid, uuid[]),
  public.save_race_session(uuid, uuid, uuid, uuid, text, public.stage_type, date, integer, boolean, boolean, integer),
  public.confirm_race_session(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, jsonb, jsonb, uuid, integer, uuid)
  to authenticated, service_role;

commit;
