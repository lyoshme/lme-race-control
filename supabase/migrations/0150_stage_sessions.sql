begin;

alter table public.seasons add column stage_format text not null default 'legacy'
  check (stage_format in ('legacy', 'sessions'));
alter table public.seasons alter column stage_format set default 'sessions';
alter table public.seasons add unique (id, championship_id);
alter type public.stage_type add value 'practice';

create function public.keep_season_stage_format()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.stage_format is distinct from old.stage_format then
    raise exception 'Формат этапов определяется при создании сезона';
  end if;
  return new;
end;
$$;
create trigger keep_season_stage_format before update of stage_format on public.seasons
  for each row execute function public.keep_season_stage_format();

create table public.race_rounds (
  id uuid primary key,
  championship_id uuid not null,
  season_id uuid not null,
  name text not null check (btrim(name) <> ''),
  track text not null check (btrim(track) <> ''),
  country text not null check (country ~ '^[A-Z]{2}$'),
  starts_on date not null,
  ends_on date check (ends_on >= starts_on),
  cover_url text,
  unique (id, season_id, championship_id),
  foreign key (season_id, championship_id)
    references public.seasons(id, championship_id) on delete cascade
);
create index race_rounds_season_idx on public.race_rounds(season_id);

create table public.race_sessions (
  id uuid primary key,
  round_id uuid not null,
  championship_id uuid not null,
  season_id uuid not null,
  name text not null check (btrim(name) <> ''),
  type public.stage_type not null,
  session_date date not null,
  sort_order integer not null check (sort_order > 0),
  show_lap_times boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  unique (id, season_id, championship_id),
  foreign key (round_id, season_id, championship_id)
    references public.race_rounds(id, season_id, championship_id) on delete cascade
);
create index race_sessions_season_idx on public.race_sessions(season_id);
create index race_sessions_round_idx on public.race_sessions(round_id);

alter table public.stages
  add column session_id uuid unique,
  add column awards_points boolean not null default true,
  add column grid_qualifying_id uuid references public.race_sessions(id) on delete set null,
  add column fastest_lap_ms integer check (fastest_lap_ms > 0),
  add foreign key (session_id, season_id, championship_id)
    references public.race_sessions(id, season_id, championship_id) on delete cascade;
create index stages_grid_qualifying_idx on public.stages(grid_qualifying_id);

-- Timing data cannot appear in public results or in a Realtime payload while hidden.
create table public.session_lap_times (
  stage_id uuid primary key references public.stages(id) on delete cascade,
  times jsonb not null
);

alter table public.race_rounds enable row level security;
alter table public.race_sessions enable row level security;
alter table public.session_lap_times enable row level security;
create policy race_rounds_read on public.race_rounds for select
  using (public.is_championship_visible(championship_id));
create policy race_sessions_read on public.race_sessions for select
  using (public.is_championship_visible(championship_id));
create policy session_lap_times_read on public.session_lap_times for select
  using (exists (
    select 1 from public.stages p join public.race_sessions s on s.id = p.session_id
    where p.id = stage_id and (
      s.show_lap_times or public.has_championship_permission(s.championship_id, 'stages')
    )
  ));
grant select on public.race_rounds, public.race_sessions, public.session_lap_times to anon, authenticated;
alter publication supabase_realtime add table public.race_rounds, public.race_sessions;

create function public.check_stage_format()
returns trigger language plpgsql set search_path = public as $$
begin
  if not exists (
    select 1 from public.seasons s where s.id = new.season_id and s.championship_id = new.championship_id
    and (s.stage_format = 'sessions') = (new.session_id is not null)
    and (new.session_id is not null or new.type::text <> 'practice')
  ) then
    raise exception 'Обновите приложение и откройте мастер этапа для этого сезона';
  end if;
  return new;
end;
$$;
create trigger check_stage_format before insert on public.stages
  for each row execute function public.check_stage_format();

create function public.lock_session_season(p_champ uuid, p_season uuid)
returns void language plpgsql set search_path = public as $$
begin
  perform public.lock_competition_season(p_champ, p_season);
  if not exists (select 1 from public.seasons where id = p_season and stage_format = 'sessions') then
    raise exception 'В этом сезоне действует прежний формат этапов';
  end if;
end;
$$;
revoke execute on function public.lock_session_season(uuid, uuid) from public, anon, authenticated;

create function public.save_race_round(
  p_champ uuid, p_season uuid, p_id uuid, p_name text, p_track text, p_country text,
  p_start date, p_end date, p_cover text, p_create boolean
)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.lock_session_season(p_champ, p_season);
  if exists (
    select 1 from public.race_sessions where round_id = p_id and season_id = p_season
    and (session_date < p_start or session_date > coalesce(p_end, p_start))
  ) then
    raise exception 'Даты этапа должны включать все его сессии';
  end if;
  if p_create then
    insert into public.race_rounds(id, championship_id, season_id, name, track, country, starts_on, ends_on, cover_url)
      values (p_id, p_champ, p_season, btrim(p_name), btrim(p_track), p_country, p_start, p_end, p_cover)
      on conflict (id) do nothing;
    if not found and not exists (
      select 1 from public.race_rounds where id = p_id and season_id = p_season and championship_id = p_champ
        and (name, track, country, starts_on, ends_on, cover_url) is not distinct from
            (btrim(p_name), btrim(p_track), p_country, p_start, p_end, p_cover)
    ) then
      raise exception 'Этот этап уже сохранён с другими параметрами';
    end if;
  else
    update public.race_rounds
       set name = btrim(p_name), track = btrim(p_track), country = p_country, starts_on = p_start,
           ends_on = p_end, cover_url = p_cover
     where id = p_id and season_id = p_season and championship_id = p_champ;
    if not found then raise exception 'Этап удалён'; end if;
  end if;
end;
$$;

create function public.save_race_session(
  p_champ uuid, p_season uuid, p_round uuid, p_id uuid, p_name text, p_type public.stage_type,
  p_date date, p_order integer, p_show_times boolean, p_create boolean
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_session public.race_sessions%rowtype;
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
  if p_create then
    insert into public.race_sessions(id, round_id, championship_id, season_id, name, type, session_date, sort_order, show_lap_times)
      values (p_id, p_round, p_champ, p_season, btrim(p_name), p_type, p_date, p_order, p_show_times)
      on conflict (id) do nothing;
    if not found and not exists (
      select 1 from public.race_sessions where id = p_id and round_id = p_round and season_id = p_season
        and (name, type, session_date, sort_order, show_lap_times) is not distinct from
            (btrim(p_name), p_type, p_date, p_order, p_show_times)
    ) then
      raise exception 'Эта сессия уже сохранена с другими параметрами';
    end if;
  else
    select * into v_session from public.race_sessions
      where id = p_id and round_id = p_round and season_id = p_season and championship_id = p_champ;
    if not found then raise exception 'Сессия удалена'; end if;
    if exists (select 1 from public.stages where session_id = p_id) and
       (v_session.type, v_session.session_date, v_session.sort_order, v_session.name)
         is distinct from (p_type, p_date, p_order, btrim(p_name)) then
      raise exception 'Для изменения программы сначала отмените результат сессии';
    end if;
    update public.race_sessions
       set name = btrim(p_name), type = p_type, session_date = p_date, sort_order = p_order,
           show_lap_times = p_show_times, updated_at = clock_timestamp()
     where id = p_id;
  end if;
end;
$$;

create function public.confirm_race_session(
  p_champ uuid, p_season uuid, p_session uuid, p_revision timestamptz,
  p_operation uuid, p_generation uuid, p_scoring uuid, p_results jsonb,
  p_times jsonb, p_grid_source uuid, p_fastest_lap_ms integer
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_session public.race_sessions%rowtype;
  v_track text;
  v_scoring public.scoring_systems%rowtype;
  v_request jsonb;
  v_existing_request jsonb;
  v_count int;
  v_drivers uuid[];
  v_results jsonb;
  v_is_race boolean;
  v_has_timing boolean;
begin
  perform public.lock_session_season(p_champ, p_season);
  if p_operation is null then raise exception 'Не указан идентификатор подтверждения'; end if;

  v_request := jsonb_build_object(
    'session', p_session, 'revision', p_revision, 'generation', p_generation,
    'scoring', p_scoring, 'results', p_results, 'times', p_times,
    'gridSource', p_grid_source, 'fastestLapMs', p_fastest_lap_ms
  );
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
  if exists (select 1 from public.stages where session_id = p_session) then
    raise exception 'Результат сессии уже подтверждён';
  end if;
  select track into strict v_track from public.race_rounds where id = v_session.round_id;
  v_is_race := v_session.type::text in ('race', 'sprint');
  v_has_timing := v_session.type::text in ('practice', 'qualifying');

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

  if p_grid_source is not null and (not v_is_race or not exists (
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
      where d.id is null or r."teamId" is distinct from d.team_id
        or r.position is null or r.position not between 1 and v_count
        or (r.pole and p_scoring is null) or (r."fastestLap" and not v_is_race)
        or (r."startPosition" is not null and (p_grid_source is null or r."startPosition" < 1))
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
    where not v_has_timing or (t.key::uuid = any(v_drivers)) is not true
      or case when jsonb_typeof(t.value) = 'number' then
        t.value::numeric not between 1 and 2147483647 or t.value::numeric <> trunc(t.value::numeric)
        else true end
  ) then
    raise exception 'Проверьте времена круга участников';
  end if;

  -- Persist only the validated protocol fields. Individual times live behind timing RLS.
  select jsonb_agg(jsonb_strip_nulls(to_jsonb(r)) || jsonb_build_object('teamId', r."teamId") order by r.position)
    into v_results from jsonb_to_recordset(p_results) as r(
      "driverId" uuid, "teamId" uuid, position int, points numeric,
      pole boolean, "fastestLap" boolean, "startPosition" int
    );

  insert into public.stage_confirmations(id, season_id, request) values (p_operation, p_season, v_request);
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
  if p_scoring is not null then perform public.recalc_standings(p_champ, p_season); end if;
  return p_operation;
end;
$$;

create function public.remove_race_item(p_champ uuid, p_season uuid, p_id uuid, p_kind text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_recalc boolean;
begin
  perform public.lock_session_season(p_champ, p_season);
  if p_kind = 'round' then
    select exists (
      select 1 from public.race_sessions s join public.stages p on s.id = p.session_id
      where s.round_id = p_id and s.season_id = p_season and p.awards_points
    ) into v_recalc;
    delete from public.race_rounds where id = p_id and season_id = p_season;
  elsif p_kind = 'session' then
    if exists (select 1 from public.stages where session_id = p_id and season_id = p_season) then
      raise exception 'Сначала отмените подтверждённый результат сессии';
    end if;
    delete from public.race_sessions where id = p_id and season_id = p_season;
  elsif p_kind = 'result' then
    delete from public.stages where id = p_id and season_id = p_season returning awards_points into v_recalc;
  else
    raise exception 'Неизвестный тип записи';
  end if;
  if v_recalc then perform public.recalc_standings(p_champ, p_season); end if;
end;
$$;

create function public.reset_session_standings(
  p_champ uuid, p_season uuid, p_generation uuid, p_updated_at timestamptz
)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.lock_session_season(p_champ, p_season);
  if not exists (
    select 1 from public.standings where championship_id = p_champ and season_id = p_season and initialized
      and generation = p_generation and updated_at = p_updated_at
  ) then
    raise exception 'Таблицы изменились. Проверьте результаты сессий и повторите сброс';
  end if;
  delete from public.stages where championship_id = p_champ and season_id = p_season and awards_points;
  delete from public.standings where championship_id = p_champ and season_id = p_season;
end;
$$;

revoke execute on function
  public.save_race_round(uuid, uuid, uuid, text, text, text, date, date, text, boolean),
  public.save_race_session(uuid, uuid, uuid, uuid, text, public.stage_type, date, integer, boolean, boolean),
  public.confirm_race_session(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, jsonb, jsonb, uuid, integer),
  public.remove_race_item(uuid, uuid, uuid, text),
  public.reset_session_standings(uuid, uuid, uuid, timestamptz)
  from public, anon;
grant execute on function
  public.save_race_round(uuid, uuid, uuid, text, text, text, date, date, text, boolean),
  public.save_race_session(uuid, uuid, uuid, uuid, text, public.stage_type, date, integer, boolean, boolean),
  public.confirm_race_session(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, jsonb, jsonb, uuid, integer),
  public.remove_race_item(uuid, uuid, uuid, text),
  public.reset_session_standings(uuid, uuid, uuid, timestamptz)
  to authenticated, service_role;

create or replace function public.initialize_standings(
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
  if exists (select 1 from public.stages where season_id = p_season and awards_points) then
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

create or replace function public.reset_standings(
  p_champ uuid, p_season uuid, p_generation uuid, p_updated_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.lock_competition_season(p_champ, p_season);
  if exists (select 1 from public.seasons where id = p_season and stage_format = 'sessions') then
    raise exception 'Обновите приложение для сброса зачёта этого сезона';
  end if;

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

create or replace function public.delete_stage(p_champ uuid, p_season uuid, p_stage uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.lock_competition_season(p_champ, p_season);

  delete from public.stages
    where id = p_stage and championship_id = p_champ and season_id = p_season and session_id is null;
  if found then
    perform public.recalc_standings(p_champ, p_season);
  end if;
end;
$$;

create or replace function public.recalc_standings(p_champ uuid, p_season uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_initialized boolean;
  v_selected_team_ids uuid[];
  v_driver_id text;
  v_team_id text;
  v_pos int;
  v_pts numeric;
  v_dp jsonb := '{}'::jsonb;
  v_tp jsonb := '{}'::jsonb;
  v_stage record;
  v_res record;
begin
  -- Блокируем строку standings до конца транзакции: параллельные
  -- подтверждения/удаления этапов сериализуются, последний пересчёт
  -- всегда видит полную историю этапов.
  select initialized, selected_team_ids
    into v_initialized, v_selected_team_ids
    from public.standings
   where championship_id = p_champ
     and season_id = p_season
     for update;

  -- Таблицы не инициализированы — пересчитывать нечего
  if not found or not v_initialized then
    return;
  end if;

  select coalesce(jsonb_object_agg(team_id, 0), '{}'::jsonb)
    into v_tp
    from unnest(v_selected_team_ids) as selected(team_id);

  -- Results created before this migration retain their original attribution.
  for v_stage in
    select results, session_id is null or type::text in ('race', 'sprint') as counts_finish
      from public.stages
     where championship_id = p_champ
       and season_id = p_season and awards_points
     order by created_at
  loop
    for v_res in
      select e.val as val
        from jsonb_array_elements(coalesce(v_stage.results, '[]'::jsonb)) as e(val)
    loop
      v_driver_id := v_res.val ->> 'driverId';
      v_team_id   := v_res.val ->> 'teamId';
      v_pos       := (v_res.val ->> 'position')::int;
      v_pts       := coalesce((v_res.val ->> 'points')::numeric, 0);

      if v_driver_id is not null then
        v_dp := v_dp || jsonb_build_object(
          v_driver_id,
          jsonb_build_object(
            'points',
            coalesce((v_dp -> v_driver_id ->> 'points')::numeric, 0) + v_pts,
            'wins',
            coalesce((v_dp -> v_driver_id ->> 'wins')::int, 0)
              + (case when v_stage.counts_finish and v_pos = 1 then 1 else 0 end),
            'podiums',
            coalesce((v_dp -> v_driver_id ->> 'podiums')::int, 0)
              + (case when v_stage.counts_finish and v_pos >= 1 and v_pos <= 3 then 1 else 0 end)
          )
        );
      end if;

      if v_team_id is not null and coalesce((v_res.val ->> 'countsForTeam')::boolean, true) then
        v_tp := v_tp || jsonb_build_object(
          v_team_id,
          coalesce((v_tp ->> v_team_id)::numeric, 0) + v_pts
        );
      end if;
    end loop;
  end loop;

  update public.standings
     set driver_points = v_dp,
         team_points = v_tp,
         updated_at = clock_timestamp()
   where championship_id = p_champ
     and season_id = p_season;
end;
$$;

commit;
