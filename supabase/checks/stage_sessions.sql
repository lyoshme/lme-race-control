-- Run on a disposable migrated Supabase database as the database owner.
-- psql -v ON_ERROR_STOP=1 -f supabase/checks/stage_sessions.sql
begin;
set local plpgsql.check_asserts = on;

do $$
declare
  owner_id uuid := gen_random_uuid();
  viewer_id uuid := gen_random_uuid();
  champ uuid;
  season uuid;
  round_id uuid := gen_random_uuid();
  practice uuid := gen_random_uuid();
  qualifying uuid := gen_random_uuid();
  qualifying_scored uuid := gen_random_uuid();
  race_one uuid := gen_random_uuid();
  race_two uuid := gen_random_uuid();
  first_result uuid := gen_random_uuid();
  practice_result uuid := gen_random_uuid();
  qual_result uuid := gen_random_uuid();
  scored_result uuid := gen_random_uuid();
  second_result uuid := gen_random_uuid();
  driver_a uuid;
  driver_b uuid;
  team_a uuid;
  team_b uuid;
  race_scoring uuid;
  qualifying_scoring uuid;
  revision timestamptz;
  generation_id uuid;
  standings_version timestamptz;
  rows jsonb;
  times jsonb;
begin
  insert into auth.users (id, email) values (owner_id, owner_id || '@example.test'), (viewer_id, viewer_id || '@example.test');
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id)::text, true);
  insert into public.championships (title) values ('Session check') returning id into champ;
  update public.profiles set is_admin = true where id = owner_id;
  update public.championships set status = 'approved' where id = champ;
  update public.profiles set is_admin = false where id = owner_id;
  select id into strict season from public.seasons where championship_id = champ and stage_format = 'sessions';
  perform public.save_race_round(champ, season, round_id, 'Monza', 'Monza', 'IT', '2027-06-12', '2027-06-13', null, true);
  perform public.save_race_round(champ, season, round_id, 'Monza', 'Monza', 'IT', '2027-06-12', '2027-06-13', null, true);
  assert (select count(*) = 1 from public.race_rounds where season_id = season);
  perform public.save_race_session(champ, season, round_id, practice, 'Practice', 'practice', '2027-06-12', 1, false, true);
  perform public.save_race_session(champ, season, round_id, practice, 'Practice', 'practice', '2027-06-12', 1, false, true);
  perform public.save_race_session(champ, season, round_id, qualifying, 'Qualifying', 'qualifying', '2027-06-12', 2, true, true);
  perform public.save_race_session(champ, season, round_id, race_one, 'Race 1', 'race', '2027-06-12', 3, false, true);
  perform public.save_race_session(champ, season, round_id, qualifying_scored, 'Qualifying 2', 'qualifying', '2027-06-13', 1, true, true);
  perform public.save_race_session(champ, season, round_id, race_two, 'Race 2', 'race', '2027-06-13', 2, false, true);
  assert (select count(*) = 0 from public.stages where season_id = season);
  assert (select count(*) = 5 from public.race_sessions where season_id = season);

  insert into public.teams (championship_id, season_id, name) values (champ, season, 'A') returning id into team_a;
  insert into public.teams (championship_id, season_id, name) values (champ, season, 'B') returning id into team_b;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (champ, season, team_a, 'First', 'Driver') returning id into driver_a;
  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (champ, season, 'Second', 'Driver') returning id into driver_b;

  rows := jsonb_build_array(
    jsonb_build_object('driverId', driver_a, 'teamId', team_a, 'position', 1, 'points', 0),
    jsonb_build_object('driverId', driver_b, 'position', 2, 'points', 0)
  );
  times := jsonb_build_object(driver_a::text, 83004, driver_b::text, 84222);
  select updated_at into revision from public.race_sessions where id = practice;
  perform public.confirm_race_session(champ, season, practice, revision, practice_result, null, null, rows, times, null, null);
  select updated_at into revision from public.race_sessions where id = qualifying;
  perform public.confirm_race_session(champ, season, qualifying, revision, qual_result, null, null, rows, times, null, null);

  perform set_config('request.jwt.claim.sub', viewer_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', viewer_id)::text, true);
  set local role authenticated;
  assert (select count(*) = 1 from public.session_lap_times where stage_id in (practice_result, qual_result));
  assert not exists (select 1 from public.stages where id = practice_result and results::text like '%83004%');
  begin
    perform public.save_race_round(champ, season, gen_random_uuid(), 'Blocked', 'Monza', 'IT', '2027-06-12', null, null, true);
    raise exception 'Viewer unexpectedly wrote a stage' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Недостаточно прав%';
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id)::text, true);
  set local role authenticated;
  assert (select count(*) = 2 from public.session_lap_times where stage_id in (practice_result, qual_result));
  perform public.save_race_session(champ, season, round_id, practice, 'Practice', 'practice', '2027-06-12', 1, true, false);
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  set local role anon;
  assert (select count(*) = 2 from public.session_lap_times where stage_id in (practice_result, qual_result));
  reset role;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id)::text, true);

  perform public.initialize_standings(champ, season, array[team_a, team_b], array[driver_b]);
  select generation into strict generation_id from public.standings where season_id = season;
  insert into public.scoring_systems (championship_id, season_id, name, points, bonus_fastest_lap)
    values (champ, season, 'Race', array[25,18], 1) returning id into race_scoring;
  insert into public.scoring_systems (championship_id, season_id, name, points)
    values (champ, season, 'Qualifying', array[2,0]) returning id into qualifying_scoring;

  select updated_at into revision from public.race_sessions where id = race_one;
  rows := jsonb_build_array(
    jsonb_build_object('driverId', driver_b, 'position', 1, 'points', 25, 'startPosition', 3),
    jsonb_build_object('driverId', driver_a, 'teamId', team_a, 'position', 2, 'points', 19, 'startPosition', 1, 'fastestLap', true)
  );
  begin
    perform public.confirm_race_session(champ, season, race_one, revision, gen_random_uuid(), generation_id,
      race_scoring, jsonb_set(rows, '{0,fastestLap}', 'true'), '{}', qualifying, 84086);
    raise exception 'Two fastest laps unexpectedly accepted' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Проверьте состав%';
  end;
  for attempt in 1..2 loop
    assert public.confirm_race_session(champ, season, race_one, revision, first_result, generation_id,
      race_scoring, rows, '{}', qualifying, 84086) = first_result;
  end loop;
  begin
    perform public.confirm_race_session(champ, season, race_one, revision, gen_random_uuid(),
      generation_id, race_scoring, rows, '{}', qualifying, 84086);
    raise exception 'Second result unexpectedly accepted' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Результат сессии уже подтверждён%';
  end;

  update public.drivers set team_id = team_b where id = driver_a;
  rows := jsonb_build_array(
    jsonb_build_object('driverId', driver_a, 'teamId', team_b, 'position', 1, 'points', 2),
    jsonb_build_object('driverId', driver_b, 'position', 2, 'points', 0)
  );
  select updated_at into revision from public.race_sessions where id = qualifying_scored;
  perform public.confirm_race_session(champ, season, qualifying_scored, revision, scored_result, generation_id,
    qualifying_scoring, rows, times, null, null);
  rows := jsonb_build_array(
    jsonb_build_object('driverId', driver_a, 'teamId', team_b, 'position', 1, 'points', 25, 'startPosition', 2),
    jsonb_build_object('driverId', driver_b, 'position', 2, 'points', 19, 'startPosition', 1, 'fastestLap', true)
  );
  select updated_at into revision from public.race_sessions where id = race_two;
  perform public.confirm_race_session(champ, season, race_two, revision, second_result, generation_id,
    race_scoring, rows, '{}', qualifying_scored, 84017);

  assert (select fastest_lap_ms = 84086 and results->0->>'startPosition' = '3'
    from public.stages where id = first_result);
  assert (select fastest_lap_ms = 84017 and results->0->>'startPosition' = '2'
    from public.stages where id = second_result);
  assert (select team_points = jsonb_build_object(team_a::text, 19, team_b::text, 27)
    and (driver_points->driver_a::text->>'points')::int = 46
    and (driver_points->driver_a::text->>'wins')::int = 1
    and (driver_points->driver_a::text->>'podiums')::int = 2
    from public.standings where season_id = season);
  perform public.remove_race_item(champ, season, scored_result, 'result');
  perform public.remove_race_item(champ, season, qualifying_scored, 'session');
  assert (select grid_qualifying_id is null and results->0->>'startPosition' = '2' from public.stages where id = second_result);
  assert (select (team_points->>team_b::text)::int = 25 from public.standings where season_id = season);

  perform public.remove_race_item(champ, season, second_result, 'result');
  assert (select fastest_lap_ms = 84086 from public.stages where id = first_result);
  assert (select team_points = jsonb_build_object(team_a::text, 19, team_b::text, 0)
    from public.standings where season_id = season);

  select updated_at into standings_version from public.standings where season_id = season;
  perform public.reset_session_standings(champ, season, generation_id, standings_version);
  assert (select count(*) = 2 from public.stages where season_id = season and not awards_points);
  assert (select count(*) = 4 from public.race_sessions where season_id = season);
  perform public.initialize_standings(champ, season, array[team_a, team_b], array[driver_b]);
  select generation into strict generation_id from public.standings where season_id = season;
  select updated_at into revision from public.race_sessions where id = race_one;
  rows := jsonb_build_array(jsonb_build_object('driverId', driver_a, 'teamId', team_b, 'position', 1, 'points', 25));
  perform public.confirm_race_session(champ, season, race_one, revision, gen_random_uuid(), generation_id,
    race_scoring, rows, '{}', null, null);
  assert (select (team_points->>team_b::text)::int = 25 from public.standings where season_id = season);
  perform public.finish_season(champ, season);
  assert (select finished_at is not null and stage_format = 'sessions' from public.seasons where id = season);
  perform public.remove_race_item(champ, season, round_id, 'round');
  assert (select count(*) = 0 from public.race_sessions where season_id = season);
  assert (select count(*) = 0 from public.stages where season_id = season);
  assert (select team_points = jsonb_build_object(team_a::text, 0, team_b::text, 0)
    from public.standings where season_id = season);
end;
$$;

rollback;
