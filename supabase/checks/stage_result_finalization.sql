-- Run against a disposable migrated Supabase database as the database owner.
-- psql -v ON_ERROR_STOP=1 -f supabase/checks/stage_result_finalization.sql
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
  planned uuid := gen_random_uuid();
  practice_result uuid := gen_random_uuid();
  original uuid := gen_random_uuid();
  replacement uuid := gen_random_uuid();
  correction uuid := gen_random_uuid();
  team_a uuid;
  team_b uuid;
  driver_a uuid;
  driver_b uuid;
  scoring uuid;
  generation_id uuid;
  standings_version timestamptz;
  revision timestamptz;
  finalized timestamptz;
  reopened timestamptz;
  finalized_again timestamptz;
  original_rows jsonb;
  changed_rows jsonb;
  edited_times jsonb;
begin
  insert into auth.users (id, email)
    values (owner_id, owner_id || '@example.test'), (viewer_id, viewer_id || '@example.test');
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id)::text, true);
  insert into public.championships (title) values ('Stage finalization check') returning id into champ;
  select id into strict season from public.seasons where championship_id = champ;
  perform public.save_race_round(champ, season, round_id, 'Monza', 'Monza', 'IT', '2027-06-12', null, null, true);
  perform public.save_race_session(champ, season, round_id, practice, 'Practice', 'practice', '2027-06-12', 1, false, true, 30);
  perform public.save_race_session(champ, season, round_id, qualifying, 'Qualifying', 'qualifying', '2027-06-12', 2, true, true, 20);
  perform public.save_race_session(champ, season, round_id, planned, 'Race', 'race', '2027-06-12', 3, false, true);

  begin
    perform public.finalize_race_round(champ, season, round_id, '{}');
    raise exception 'An empty stage unexpectedly finalized' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Сначала сохраните результаты%';
  end;

  insert into public.teams (championship_id, season_id, name) values (champ, season, 'A') returning id into team_a;
  insert into public.teams (championship_id, season_id, name) values (champ, season, 'B') returning id into team_b;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (champ, season, team_a, 'A', 'Driver') returning id into driver_a;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (champ, season, team_b, 'B', 'Driver') returning id into driver_b;

  select updated_at into revision from public.race_sessions where id = practice;
  perform public.confirm_race_session(champ, season, practice, revision, practice_result, null, null,
    jsonb_build_array(
      jsonb_build_object('driverId', driver_b, 'teamId', team_b, 'position', 1, 'points', 0),
      jsonb_build_object('driverId', driver_a, 'teamId', team_a, 'position', 2, 'points', 0)
    ),
    jsonb_build_object(driver_b::text, 83000), null, null);

  perform public.initialize_standings(champ, season, array[team_a, team_b], '{}');
  select generation into strict generation_id from public.standings where season_id = season;
  insert into public.scoring_systems (championship_id, season_id, name, points)
    values (champ, season, 'Qualifying', array[10,5]) returning id into scoring;
  select updated_at into revision from public.race_sessions where id = qualifying;
  original_rows := jsonb_build_array(
    jsonb_build_object('driverId', driver_a, 'teamId', team_a, 'position', 1, 'points', 10),
    jsonb_build_object('driverId', driver_b, 'teamId', team_b, 'position', 2, 'points', 5)
  );
  perform public.confirm_race_session(champ, season, qualifying, revision, original, generation_id,
    scoring, original_rows, jsonb_build_object(driver_a::text, 83000, driver_b::text, 85000), null, null);
  update public.drivers set team_id = team_b where id = driver_a;

  edited_times := jsonb_build_object(driver_a::text, 84000, driver_b::text, 82000);
  begin
    perform public.confirm_race_session(champ, season, qualifying, revision, gen_random_uuid(), generation_id,
      scoring, original_rows, edited_times, null, null, original);
    raise exception 'An out-of-order timed result unexpectedly saved' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Места в сессии с лимитом%';
  end;
  assert exists (select 1 from public.stages where id = original);

  changed_rows := jsonb_build_array(
    jsonb_build_object('driverId', driver_b, 'teamId', team_b, 'position', 1, 'points', 10),
    jsonb_build_object('driverId', driver_a, 'teamId', team_a, 'position', 2, 'points', 5)
  );
  for attempt in 1..2 loop
    assert public.confirm_race_session(champ, season, qualifying, revision, replacement, generation_id,
      scoring, changed_rows, edited_times, null, null, original) = replacement;
  end loop;
  assert (select count(*) = 1 from public.stages where session_id = qualifying);
  assert (select r.results -> 1 ->> 'teamId' = team_a::text from public.stages r where r.id = replacement);
  assert (select team_points = jsonb_build_object(team_a::text, 5, team_b::text, 10)
    from public.standings where season_id = season);
  assert (select t.times = edited_times from public.session_lap_times t where stage_id = replacement);

  begin
    perform public.confirm_race_session(champ, season, qualifying, revision, gen_random_uuid(), generation_id,
      scoring, changed_rows, edited_times, null, null, original);
    raise exception 'Stale edit unexpectedly saved' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Результат изменился%';
  end;
  begin
    perform public.finalize_race_round(champ, season, round_id, array[original, practice_result]);
    raise exception 'A stale round snapshot unexpectedly finalized' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Результаты изменились%';
  end;

  finalized := public.finalize_race_round(champ, season, round_id, array[replacement, practice_result]);
  assert finalized is not null;
  assert (select finalized_at = finalized from public.race_rounds where id = round_id);
  assert public.finalize_race_round(champ, season, round_id, array[practice_result, replacement]) = finalized;
  assert public.confirm_race_session(champ, season, qualifying, revision, replacement, generation_id,
    scoring, changed_rows, edited_times, null, null, original) = replacement;

  begin
    perform public.confirm_race_session(champ, season, qualifying, revision, gen_random_uuid(), generation_id,
      scoring, changed_rows, edited_times, null, null, replacement);
    raise exception 'A finalized result unexpectedly changed' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Итоги этапа подведены%';
  end;
  begin
    perform public.remove_race_item(champ, season, planned, 'session');
    raise exception 'A session in a finalized stage unexpectedly disappeared' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Итоги этапа подведены%';
  end;
  begin
    perform public.remove_race_item(champ, season, round_id, 'round');
    raise exception 'A finalized stage unexpectedly disappeared' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Итоги этапа подведены%';
  end;
  select updated_at into strict standings_version from public.standings where season_id = season;
  begin
    perform public.reset_session_standings(champ, season, generation_id, standings_version);
    raise exception 'Standings with finalized points unexpectedly reset' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Итоги этапа подведены%';
  end;
  assert exists (select 1 from public.stages where id = replacement);

  perform set_config('request.jwt.claim.sub', viewer_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', viewer_id)::text, true);
  set local role authenticated;
  begin
    perform public.reopen_race_round(champ, season, round_id, finalized);
    raise exception 'A viewer unexpectedly reopened the stage' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Недостаточно прав%';
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id)::text, true);

  perform public.reopen_race_round(champ, season, round_id, finalized);
  select reopened_at into strict reopened from public.race_rounds where id = round_id and finalized_at is null;
  assert reopened is not null;
  perform public.reopen_race_round(champ, season, round_id, finalized);
  assert (select reopened_at = reopened from public.race_rounds where id = round_id);
  assert (select team_points = jsonb_build_object(team_a::text, 5, team_b::text, 10)
    from public.standings where season_id = season);

  begin
    perform public.finalize_race_round(champ, season, round_id, array[replacement, practice_result]);
    raise exception 'A stale approval unexpectedly locked the reopened stage' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Этап вернули к редактированию%';
  end;

  assert public.confirm_race_session(champ, season, qualifying, revision, correction, generation_id,
    scoring, original_rows, jsonb_build_object(driver_a::text, 83000, driver_b::text, 85000),
    null, null, replacement) = correction;
  assert (select team_points = jsonb_build_object(team_a::text, 10, team_b::text, 5)
    from public.standings where season_id = season);

  finalized_again := public.finalize_race_round(champ, season, round_id, array[correction, practice_result], reopened);
  assert finalized_again > finalized;
  begin
    perform public.reopen_race_round(champ, season, round_id, finalized);
    raise exception 'A stale request unexpectedly reopened a new approval' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Итоги уже обновились%';
  end;
  assert (select finalized_at = finalized_again from public.race_rounds where id = round_id);

  perform public.delete_season(champ, season);
  assert not exists (select 1 from public.race_rounds where id = round_id);
end;
$$;

rollback;
